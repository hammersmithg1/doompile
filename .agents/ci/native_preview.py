#!/usr/bin/env python3
"""Cache a Debug-only native shell, then test it with the current JS bundle.

This is a preview protocol, not a release artifact producer. Xcode still runs on
macOS; dispatching the workflow and collecting its captures can run on Linux.
The cache contains build-for-testing Products and an independent XCTest runner.
It never contains the app's replaceable Bundle directory.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform as host_platform
import plistlib
import shutil
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[2]
SCHEMA = 1
SHELL_KIND = 'doompile-native-preview-shell'
BUNDLE_KIND = 'doompile-native-preview-bundle'
SHELL_STAMP = 'native-preview-shell'
BUNDLE_MANIFEST = 'DoompilePreview.json'
ENVIRONMENT_INPUTS = (
    'DOOMPILE_PUBLIC_URL', 'DOOMPILE_PREVIOUS_PUBLIC_URL',
    'DOOMPILE_MACOS_UPDATE_FEED_URL', 'DOOMPILE_MACOS_UPDATE_PUBLIC_KEY',
    'DOOMPILE_MACOS_HOST_SANDBOX',
)
EXCLUDED_DIRS = {'node_modules', 'build', 'Pods', 'DerivedData', 'dist',
                 '__pycache__', '.git', '.next', 'Bundle'}


def digest_bytes(value):
    return hashlib.sha256(value).hexdigest()


def digest_json(value):
    return digest_bytes(json.dumps(value, sort_keys=True, separators=(',', ':')).encode())


def digest_file(path):
    value = hashlib.sha256()
    with path.open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            value.update(block)
    return value.hexdigest()


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, sort_keys=True, indent=2) + '\n')


def files_under(root, *, excluded_dirs=EXCLUDED_DIRS):
    """Walk deterministic source trees without generated/installed directories."""
    if root.is_symlink():
        raise ValueError('Source inputs cannot be symbolic links: ' + str(root))
    if not root.exists():
        return []
    result = []
    for base, directories, files in os.walk(root):
        directories[:] = sorted(d for d in directories if d not in excluded_dirs)
        for directory in directories:
            path = Path(base) / directory
            if path.is_symlink():
                raise ValueError('Source inputs cannot be symbolic links: ' + str(path))
        result.extend(Path(base) / name for name in sorted(files))
    return result


def input_hashes(root, paths):
    result = {}
    for path in sorted(set(paths)):
        if path.is_symlink():
            raise ValueError('Source inputs cannot be symbolic links: ' + str(path))
        result[path.relative_to(root).as_posix()] = digest_file(path)
    return result


def native_inputs(root, target, driver):
    required = [root / name for name in (
        'package.json', 'package-lock.json', 'react-native.config.js',
        '.agents/ci/native_preview.py', 'infra/apple_links.py',
        f'apps/{target}/Podfile', f'apps/{target}/Podfile.lock',
        f'apps/{target}/generate_project.py',
    )]
    required.append(root / 'apps/native/fixtures/browser-compat.mp4')
    driver = root / driver
    required.append(driver)
    if target == 'macos':
        required.append(root / 'apps/macos/update_configuration.py')
        required.append(root / 'apps/macos/Doompile.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved')
    if target == 'ios':
        required.append(root / 'apps/ios/PrivacyInfo.xcprivacy')
    for path in required:
        if not path.is_file():
            raise ValueError('Missing native preview input: ' + str(path.relative_to(root)))
    # prepare.py imports only the selected runtime patch. All shared build
    # steps and unknown files keep invalidating both platforms.
    other_patch = 'patch_macos_runtime.py' if target == 'ios' else 'patch_ios_runtime.py'
    native = [path for path in files_under(root / 'apps/native')
              if path.suffix in ('.swift', '.mm', '.m', '.h', '.c', '.cpp', '.py', '.rb')
              and path != root / 'apps/native' / other_patch
              and (target == 'ios' or path.name != 'DPAgenticSearch.mm')]
    host = [path for path in files_under(root / f'apps/{target}/Doompile')
            if path.name not in ('Info.plist', 'Info-Release.plist', 'App.entitlements')]
    # The independent Watch UI test runner is not compiled into the iPhone shell.
    watch = [path for folder in ('DoompileWatch', 'DoompileWatchWidgets')
             for path in files_under(root / 'apps/watch' / folder)
             if path.name != 'Info.plist'] if target == 'ios' else []
    search_root = root / 'apps/ios/GigaSearch'
    search = [path for path in files_under(search_root)
              if search_root / 'Resources' in path.parents
              or path.parent == search_root and path.suffix in ('.swift', '.xcprivacy')] if target == 'ios' else []
    share = [path for path in files_under(root / 'apps/ios/Share')
             if path.suffix in ('.swift', '.xcprivacy')] if target == 'ios' else []
    assets = files_under(root / 'packages/design/BrandAssets.xcassets')
    if not assets:
        raise ValueError('Generated BrandAssets.xcassets are required for native preview')
    return input_hashes(root, required + native + host + watch + search + share + assets)


def command_output(command):
    return subprocess.run(command, check=True, text=True, capture_output=True).stdout.strip()


def toolchain_identity(target):
    if host_platform.system() != 'Darwin':
        raise ValueError('Native shell fingerprinting runs on the hosted macOS runner')
    sdk = 'iphonesimulator' if target == 'ios' else 'macosx'
    return {
        'xcode': command_output(['xcodebuild', '-version']),
        'sdk': sdk,
        'sdkVersion': command_output(['xcrun', '--sdk', sdk, '--show-sdk-version']),
        'sdkBuild': command_output(['xcrun', '--sdk', sdk, '--show-sdk-build-version']),
        'macOS': command_output(['sw_vers', '-productVersion']),
        'macOSBuild': command_output(['sw_vers', '-buildVersion']),
        'hostArchitecture': host_platform.machine(),
        'cocoaPods': command_output(['pod', '--version']),
    }


def fingerprint(root, target, *, driver='apps/native/PreviewTests.swift',
                arch=None, configuration='Debug', toolchain=None, environment=None):
    environment = os.environ if environment is None else environment
    if configuration != 'Debug':
        raise ValueError('Preview shells must use Debug; release products cannot be cached here')
    arch = arch or host_platform.machine().replace('aarch64', 'arm64')
    if arch not in ('arm64', 'x86_64'):
        raise ValueError('Preview shells require exactly one supported architecture')
    if environment.get('DOOMPILE_PREVIEW_UI_TESTS') != '1':
        raise ValueError('Set DOOMPILE_PREVIEW_UI_TESTS=1 for the independent preview driver')
    identity = {
        'schema': SCHEMA, 'kind': SHELL_KIND, 'platform': target,
        'configuration': configuration, 'architecture': arch,
        'driver': str(PurePosixPath(driver)),
        'buildSettings': {'ONLY_ACTIVE_ARCH': 'YES', 'ARCHS': arch,
                          'CODE_SIGN_IDENTITY': '-',
                          **({'CODE_SIGN_ENTITLEMENTS': ''} if target == 'macos' else {}),
                          'RCT_NEW_ARCH_ENABLED': '1', 'DOOMPILE_PREVIEW_UI_TESTS': '1'},
        # Public instance settings affect native Info/entitlements. Only their
        # digest is persisted; host-specific addresses stay outside the source.
        'instanceSettingsSHA256': digest_json({name: environment.get(name, '')
                                               for name in ENVIRONMENT_INPUTS}),
        'toolchain': toolchain if toolchain is not None else toolchain_identity(target),
        'inputs': native_inputs(root, target, driver),
    }
    return {'key': digest_json(identity), 'identity': identity}


def source_identity(root):
    paths = [root / name for name in ('index.js', 'package.json', 'package-lock.json',
                                      'babel.config.js', 'metro.config.js', 'react-native.config.js')]
    for package in sorted((root / 'packages').iterdir()):
        # The editor dist module is regenerated by every bundle operation, but
        # design/dist contains checked-in images imported directly by the app.
        # Include other packages too, so a future shared module cannot evade
        # freshness checks merely by living outside the current three packages.
        if package.is_dir():
            excluded = EXCLUDED_DIRS if package.name == 'editor' else EXCLUDED_DIRS - {'dist'}
            paths.extend(files_under(package, excluded_dirs=excluded))
        else:
            paths.append(package)
    paths = [path for path in paths if path.is_file()]
    commit = command_output(['git', '-C', str(root), 'rev-parse', 'HEAD'])
    return {'commit': commit, 'inputsSHA256': digest_json(input_hashes(root, paths))}


def inventory(root, *, exclude=(), allow_absolute_internal=False):
    """Hash files and link targets, permitting internal framework symlinks only."""
    result = {}
    for base, directories, files in os.walk(root, followlinks=False):
        for name in sorted(directories + files):
            path = Path(base) / name
            relative = path.relative_to(root).as_posix()
            if relative in exclude:
                continue
            if path.is_symlink():
                link = os.readlink(path)
                if ((Path(link).is_absolute() and not allow_absolute_internal)
                        or not path.resolve().is_relative_to(root.resolve())):
                    raise ValueError('Preview product symlink escapes its directory: ' + relative)
                result[relative] = {'link': link}
            elif path.is_file():
                result[relative] = {'sha256': digest_file(path), 'executable': bool(path.stat().st_mode & 0o111)}
    return result


def safe_child(root, relative):
    name = PurePosixPath(relative)
    if name.is_absolute() or '..' in name.parts or not name.parts:
        raise ValueError('Invalid relative preview product path: ' + str(relative))
    path = root.joinpath(*name.parts)
    if not path.resolve().is_relative_to(root.resolve()):
        raise ValueError('Preview product path escapes its directory: ' + str(relative))
    return path


def replace_directory(temporary, destination, marker):
    if destination.exists():
        if destination.is_symlink() or not (destination / marker).is_file():
            raise ValueError('Refusing to replace a directory not owned by native preview: ' + str(destination))
        shutil.rmtree(destination)
    temporary.rename(destination)


def bundle(root, target, destination):
    destination = destination.resolve()
    destination.parent.mkdir(parents=True, exist_ok=True)
    before = source_identity(root)
    with tempfile.TemporaryDirectory(prefix='.preview-bundle-', dir=destination.parent) as temporary:
        output = Path(temporary) / 'Bundle'
        output.mkdir()
        environment = {**os.environ, 'DOOMPILE_NATIVE_PLATFORM': target, 'RCT_NEW_ARCH_ENABLED': '1'}
        subprocess.run(['npm', 'run', 'editor:build'], cwd=root, env=environment, check=True)
        runtime = 'react-native-macos' if target == 'macos' else 'react-native'
        subprocess.run(['node', str(root / f'node_modules/{runtime}/cli.js'), 'bundle',
                        '--entry-file', 'index.js', '--platform', target, '--dev', 'false',
                        '--minify', 'true', '--max-workers', '2',
                        '--bundle-output', str(output / 'main.jsbundle'),
                        '--sourcemap-output', str(output / 'main.jsbundle.map'),
                        '--assets-dest', str(output)], cwd=root, env=environment, check=True)
        if source_identity(root) != before:
            raise ValueError('Sources changed while bundling; run native preview again')
        if not (output / 'main.jsbundle').is_file():
            raise ValueError('Metro did not produce main.jsbundle')
        contents = inventory(output)
        metadata = {'schema': SCHEMA, 'kind': BUNDLE_KIND, 'platform': target,
                    'source': before, 'bundleSHA256': digest_json(contents), 'files': contents}
        write_json(output / BUNDLE_MANIFEST, metadata)
        replace_directory(output, destination, BUNDLE_MANIFEST)
    return {'bundle': str(destination), 'bundle_hash': metadata['bundleSHA256'],
            'source_commit': before['commit']}


def validate_bundle(root, target, directory):
    metadata = json.loads((directory / BUNDLE_MANIFEST).read_text())
    if metadata.get('schema') != SCHEMA or metadata.get('kind') != BUNDLE_KIND or metadata.get('platform') != target:
        raise ValueError('Bundle is not a compatible native preview bundle')
    if metadata.get('source') != source_identity(root):
        raise ValueError('Preview bundle is stale for the current source; rebundle before testing')
    actual = inventory(directory, exclude=(BUNDLE_MANIFEST,))
    if actual != metadata.get('files') or digest_json(actual) != metadata.get('bundleSHA256'):
        raise ValueError('Preview bundle content does not match its provenance')
    if not (directory / 'main.jsbundle').is_file():
        raise ValueError('Preview bundle is missing main.jsbundle')
    return metadata


def app_paths(products, target):
    relative = ('Debug-iphonesimulator/' if target == 'ios' else 'Debug/') + 'Doompile.app'
    app = safe_child(products, relative)
    resources = app if target == 'ios' else app / 'Contents/Resources'
    info_path = app / ('Info.plist' if target == 'ios' else 'Contents/Info.plist')
    info = plistlib.loads(info_path.read_bytes())
    expected = 'app.doompile' if target == 'ios' else 'app.doompile.macos'
    if info.get('CFBundleIdentifier') != expected or info.get('DoompileBuildCommit') != SHELL_STAMP:
        raise ValueError('Expected a dedicated native-preview-shell app, not a release product')
    executable = info.get('CFBundleExecutable')
    if executable != 'Doompile':
        raise ValueError('Unexpected native preview executable')
    binary = app / ('Doompile' if target == 'ios' else 'Contents/MacOS/Doompile')
    if not binary.is_file():
        raise ValueError('Missing native preview executable')
    return app, resources / 'Bundle', binary


def relocate_xctestrun(value, original_products):
    """Xcode supports __TESTROOT__ for products adjacent to the xctestrun file."""
    if isinstance(value, dict):
        return {key: relocate_xctestrun(item, original_products) for key, item in value.items()}
    if isinstance(value, list):
        return [relocate_xctestrun(item, original_products) for item in value]
    if isinstance(value, str):
        return value.replace(str(original_products.resolve()), '__TESTROOT__')
    return value


def validate_xctestrun(data, products, app):
    references = []
    def walk(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if key in ('TestBundlePath', 'TestHostPath', 'UITargetAppPath'):
                    resolved = item
                    if isinstance(item, str) and item.startswith('__TESTHOST__/'):
                        host = value.get('TestHostPath', '')
                        resolved = host + item[len('__TESTHOST__'):]
                    if not isinstance(resolved, str) or not resolved.startswith('__TESTROOT__/'):
                        raise ValueError('XCTest product path must be relative to __TESTROOT__: ' + key)
                    if not safe_child(products, resolved[len('__TESTROOT__/'):]).exists():
                        raise ValueError('XCTest refers to a missing preview product: ' + str(item))
                    references.append((key, resolved))
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)
        elif isinstance(value, str) and value.startswith('__TESTROOT__/'):
            # XCTest environment variables can contain colon-delimited search
            # paths mixing product paths and __PLATFORMS__ SDK framework paths.
            for item in value.split(':'):
                if item.startswith('__TESTROOT__/') and not safe_child(products, item[len('__TESTROOT__/'):]).exists():
                    raise ValueError('XCTest refers to a missing preview product: ' + item)
    walk(data)
    expected = '__TESTROOT__/' + app.relative_to(products).as_posix()
    if not any(key == 'UITargetAppPath' and path == expected for key, path in references):
        raise ValueError('XCTest must target the dedicated Doompile preview app')
    if not any(key == 'TestBundlePath' for key, _ in references):
        raise ValueError('XCTest preview driver is missing')


def seal(target, products, destination, current):
    products = products.resolve()
    destination = destination.resolve()
    if destination.exists():
        raise ValueError('A native shell cache is immutable; choose an empty cache directory')
    destination.parent.mkdir(parents=True, exist_ok=True)
    app_paths(products, target)
    runs = list(products.glob('*.xctestrun'))
    if len(runs) != 1:
        raise ValueError('Expected exactly one build-for-testing xctestrun')
    # Validate links before copying, so an external framework link cannot make
    # inventory or later operations read/write outside the selected products.
    inventory(products, allow_absolute_internal=True)
    with tempfile.TemporaryDirectory(prefix='.preview-shell-', dir=destination.parent) as temporary:
        staged = Path(temporary) / 'cache'
        copied = staged / 'Products'
        shutil.copytree(products, copied, symlinks=True)
        # Some build products use absolute links to another product. Rewrite
        # these links before caching so neither workspace paths nor the first
        # runner's DerivedData directory are needed by the next preview.
        for relative, item in inventory(products, allow_absolute_internal=True).items():
            if 'link' in item and Path(item['link']).is_absolute():
                link = copied / relative
                target_path = copied / (products / relative).resolve().relative_to(products)
                link.unlink()
                link.symlink_to(os.path.relpath(target_path, link.parent))
        app, resource_bundle, _ = app_paths(copied, target)
        if not resource_bundle.is_dir():
            raise ValueError('Cold preview app is missing its Bundle resources')
        shutil.rmtree(resource_bundle)
        run_name = f'DoompilePreview-{target}.xctestrun'
        data = relocate_xctestrun(plistlib.loads(runs[0].read_bytes()), products)
        (copied / runs[0].name).unlink()
        validate_xctestrun(data, copied, app)
        (copied / run_name).write_bytes(plistlib.dumps(data))
        manifest = {'schema': SCHEMA, 'kind': SHELL_KIND, **current,
                    'xctestrun': run_name, 'files': inventory(copied)}
        write_json(staged / 'manifest.json', manifest)
        staged.rename(destination)
    return {'cache_dir': str(destination), 'cache_key': current['key']}


def validate_cache(target, directory, current):
    manifest_path = directory / 'manifest.json'
    metadata = json.loads(manifest_path.read_text())
    if metadata.get('schema') != SCHEMA or metadata.get('kind') != SHELL_KIND:
        raise ValueError('Not a native preview shell cache')
    if metadata.get('key') != current['key'] or metadata.get('identity') != current['identity']:
        raise ValueError('Native preview inputs changed; build a new native shell')
    products = directory / 'Products'
    if inventory(products) != metadata.get('files'):
        raise ValueError('Native preview cache content does not match its manifest')
    run = safe_child(products, metadata.get('xctestrun', ''))
    if run.name != f'DoompilePreview-{target}.xctestrun':
        raise ValueError('Unexpected native preview XCTest filename')
    app, resources, _ = app_paths(products, target)
    if resources.exists():
        raise ValueError('A native preview cache must not carry an old JS bundle')
    validate_xctestrun(plistlib.loads(run.read_bytes()), products, app)
    return metadata, digest_file(manifest_path)


def hydrate(root, target, directory, bundle_directory, destination, current):
    metadata, shell_hash = validate_cache(target, directory, current)
    current_bundle = validate_bundle(root, target, bundle_directory)
    destination = destination.resolve()
    if destination.exists():
        raise ValueError('Preview output must be a new directory; cached products remain immutable')
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.preview-run-', dir=destination.parent) as temporary:
        copied = Path(temporary) / 'Products'
        shutil.copytree(directory / 'Products', copied, symlinks=True)
        app, resources, binary = app_paths(copied, target)
        native_hash = digest_file(binary)
        shutil.copytree(bundle_directory, resources)
        # Preserve entitlements of the Debug shell (including simulator runner
        # requirements); resign only the outer app whose resources changed.
        subprocess.run(['codesign', '--force', '--sign', '-', '--timestamp=none',
                        '--preserve-metadata=identifier,entitlements,flags', str(app)], check=True)
        subprocess.run(['codesign', '--verify', '--deep', '--strict', str(app)], check=True)
        if digest_file(binary) != native_hash:
            # Mach-O code signatures are stored inside the binary and can be
            # rewritten by codesign. Record both before and after for provenance.
            signed_hash = digest_file(binary)
        else:
            signed_hash = native_hash
        if source_identity(root) != current_bundle['source']:
            raise ValueError('Sources changed during preview hydration; rebundle before testing')
        provenance = {'schema': SCHEMA, 'kind': 'doompile-native-preview-run',
                      'platform': target, 'cacheKey': current['key'],
                      'cachedShellManifestSHA256': shell_hash,
                      'nativeExecutableSHA256': native_hash,
                      'signedExecutableSHA256': signed_hash,
                      'bundleSHA256': current_bundle['bundleSHA256'],
                      'source': current_bundle['source']}
        write_json(copied / 'preview-provenance.json', provenance)
        copied.rename(destination)
    final_app, _, _ = app_paths(destination, target)
    return {'xctestrun': str(destination / metadata['xctestrun']), 'app': str(final_app),
            'provenance': str(destination / 'preview-provenance.json'),
            'cache_key': current['key'], 'bundle_hash': current_bundle['bundleSHA256'],
            'native_sha256': native_hash, 'source_commit': current_bundle['source']['commit']}


def emit(result, github_output):
    print(json.dumps(result, sort_keys=True))
    if github_output:
        output = os.environ.get('GITHUB_OUTPUT')
        if not output:
            raise ValueError('--github-output requires GITHUB_OUTPUT')
        with open(output, 'a') as stream:
            for key, value in result.items():
                if isinstance(value, (str, int)):
                    if '\n' in str(value) or '\r' in str(value):
                        raise ValueError('Invalid multiline GitHub output')
                    stream.write(f'{key}={value}\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('fingerprint', 'bundle', 'seal', 'hydrate'))
    parser.add_argument('platform', choices=('ios', 'macos'))
    parser.add_argument('--driver', default='apps/native/PreviewTests.swift')
    parser.add_argument('--arch')
    parser.add_argument('--configuration', default='Debug', choices=('Debug',))
    parser.add_argument('--products', type=Path)
    parser.add_argument('--cache-dir', type=Path)
    parser.add_argument('--bundle-dir', type=Path)
    parser.add_argument('--output-dir', type=Path)
    parser.add_argument('--github-output', action='store_true')
    args = parser.parse_args()
    needed = {'bundle': ('bundle_dir',), 'seal': ('products', 'cache_dir'),
              'hydrate': ('cache_dir', 'bundle_dir', 'output_dir')}.get(args.command, ())
    for name in needed:
        if getattr(args, name) is None:
            parser.error('--' + name.replace('_', '-') + ' is required for ' + args.command)
    try:
        if args.command == 'bundle':
            result = bundle(ROOT, args.platform, args.bundle_dir)
        else:
            current = fingerprint(ROOT, args.platform, driver=args.driver, arch=args.arch,
                                  configuration=args.configuration)
            if args.command == 'fingerprint':
                result = {'key': current['key'], 'platform': args.platform,
                          'arch': current['identity']['architecture']}
            elif args.command == 'seal':
                result = seal(args.platform, args.products, args.cache_dir, current)
            else:
                result = hydrate(ROOT, args.platform, args.cache_dir, args.bundle_dir, args.output_dir, current)
        emit(result, args.github_output)
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        parser.exit(1, 'Native preview: ' + str(error) + '\n')


if __name__ == '__main__':
    main()
