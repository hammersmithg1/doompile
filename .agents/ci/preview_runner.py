#!/usr/bin/env python3
"""Refresh only the independent XCTest runner in a verified preview shell.

The parent cache remains immutable. Its native inputs must match the current
checkout exactly except for the two explicit XCTest sources and one preview audio fixture. The selected
driver remains PreviewTests.swift; NotesTests.swift is absent from this build.
The standalone project has no app target, CocoaPods integration, or app-target
dependency.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('preview_runner_native_preview', ROOT / '.agents/ci/native_preview.py')
preview = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(preview)
DRIVER = 'apps/native/PreviewTests.swift'
TEST_SOURCES = frozenset((DRIVER, 'apps/native/NotesTests.swift'))
AUDIO_FIXTURE = 'apps/native/fixtures/browser-compat.mp4'
TEST_INPUTS = TEST_SOURCES | {AUDIO_FIXTURE}
TARGET = 'DoompileUITests'
WORK_MARKER = '.doompile-preview-runner-work.json'


def validate_parent(target, directory, current):
    """Allow only explicit XCTest changes while retaining the preview driver."""
    if any(path.is_symlink() for path in (directory, directory / 'manifest.json', directory / 'Products')):
        raise ValueError('Parent cache root members cannot be symbolic links')
    metadata = json.loads((directory / 'manifest.json').read_text())
    identity = metadata.get('identity')
    if not isinstance(identity, dict) or metadata.get('key') != preview.digest_json(identity):
        raise ValueError('Parent preview key does not match its full identity')
    selected = os.environ.get('PREVIEW_RUNNER_SEED_KEY')
    if selected and (len(selected) != 64 or any(c not in '0123456789abcdef' for c in selected) or metadata['key'] != selected):
        raise ValueError('Parent preview key differs from the explicitly selected runner seed')
    old = {'key': metadata['key'], 'identity': identity}
    preview.validate_cache(target, directory, old)
    if current.get('key') != preview.digest_json(current.get('identity')):
        raise ValueError('Current preview key does not match its full identity')
    new_identity = current['identity']
    for value in (identity, new_identity):
        if value.get('platform') != target or value.get('driver') != DRIVER:
            raise ValueError('Runner refresh requires the selected preview driver and platform')
        if value.get('configuration') != 'Debug':
            raise ValueError('Runner refresh supports Debug preview shells only')
        if not isinstance(value.get('inputs'), dict) or not TEST_INPUTS.issubset(value['inputs']):
            raise ValueError('Runner refresh identity is missing an explicit XCTest source or preview fixture input')
    # native_inputs fingerprints every shared Swift file, including the full
    # NotesTests driver that the preview generator never compiles. Exempt only
    # these sources and the exact preview-only audio fixture; generator/toolchain
    # hashes still prove the same application graph.
    old_native = {**identity, 'inputs': {key: value for key, value in identity['inputs'].items() if key not in TEST_INPUTS}}
    new_native = {**new_identity, 'inputs': {key: value for key, value in new_identity['inputs'].items() if key not in TEST_INPUTS}}
    if old_native != new_native:
        raise ValueError('Runner refresh rejects changes to non-test native inputs or toolchain')
    if all(identity['inputs'][path] == new_identity['inputs'][path] for path in TEST_INPUTS):
        raise ValueError('Runner refresh requires a changed XCTest source or explicit preview fixture input')
    return metadata


def _test_target(data):
    targets = []
    def walk(value):
        if isinstance(value, dict):
            if 'TestBundlePath' in value:
                targets.append(value)
            for item in value.values():
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)
    walk(data)
    if len(targets) != 1:
        raise ValueError('Expected exactly one independent XCTest target')
    target = targets[0]
    if target.get('BlueprintName', TARGET) != TARGET:
        raise ValueError('Unexpected XCTest target name')
    return target


def runner_layout(products, target, data):
    item = _test_target(data)
    config = 'Debug-iphonesimulator' if target == 'ios' else 'Debug'
    host_relative = f'{config}/{TARGET}-Runner.app'
    host_token = '__TESTROOT__/' + host_relative
    test_suffix = ('PlugIns/' if target == 'ios' else 'Contents/PlugIns/') + TARGET + '.xctest'
    if item.get('TestHostPath') != host_token:
        raise ValueError('Unexpected XCTest runner host path')
    if item.get('TestBundlePath') not in ('__TESTHOST__/' + test_suffix, host_token + '/' + test_suffix):
        raise ValueError('Unexpected XCTest bundle path')
    host = preview.safe_child(products, host_relative)
    test = preview.safe_child(products, host_relative + '/' + test_suffix)
    if host.is_symlink() or test.is_symlink() or not host.is_dir() or not test.is_dir():
        raise ValueError('The XCTest runner and bundle must be real product directories')
    bundle = 'app.doompile' if target == 'ios' else 'app.doompile.macos'
    for path, identifier, executable in (
        (host, bundle + '.uitests.xctrunner', TARGET + '-Runner'),
        (test, bundle + '.uitests', TARGET),
    ):
        info = path / ('Info.plist' if target == 'ios' else 'Contents/Info.plist')
        values = plistlib.loads(info.read_bytes())
        if values.get('CFBundleIdentifier') != identifier or values.get('CFBundleExecutable') != executable:
            raise ValueError('Unexpected independent XCTest bundle identity')
        executable_path = path / (executable if target == 'ios' else 'Contents/MacOS/' + executable)
        if not executable_path.is_file() or executable_path.is_symlink():
            raise ValueError('Missing independent XCTest executable')
    binary = test / (TARGET if target == 'ios' else 'Contents/MacOS/' + TARGET)
    return host, test, binary


def generate_project(root, target, directory):
    """A one-target UI-testing project with Target Application=None."""
    directory.mkdir(parents=True, exist_ok=False)
    shutil.copyfile(root / DRIVER, directory / 'PreviewTests.swift')
    shutil.copyfile(root / AUDIO_FIXTURE, directory / 'browser-compat.mp4')
    objects = {}
    def ident(name):
        return hashlib.sha1(('preview-runner:' + target + ':' + name).encode()).hexdigest()[:24].upper()
    def q(value):
        return json.dumps(str(value))
    def arr(values):
        return '(' + ', '.join(values) + ',)' if values else '()'
    def obj(label, isa, **values):
        key = ident(label)
        objects[key] = '{isa = ' + isa + '; ' + ' '.join(k + ' = ' + v + ';' for k, v in values.items()) + ' };'
        return key
    deployment = ({'SDKROOT': q('macosx'), 'MACOSX_DEPLOYMENT_TARGET': q('14.0'), 'ENABLE_HARDENED_RUNTIME': 'YES'}
                  if target == 'macos' else
                  {'SDKROOT': q('iphoneos'), 'SUPPORTED_PLATFORMS': q('iphonesimulator'),
                   'IPHONEOS_DEPLOYMENT_TARGET': q('17.0'), 'TARGETED_DEVICE_FAMILY': q('1')})
    def configs(name, extra):
        settings = {**deployment, 'CLANG_ENABLE_MODULES': 'YES', 'CLANG_ENABLE_OBJC_ARC': 'YES',
                    'SWIFT_VERSION': q('5.0'), 'SWIFT_OPTIMIZATION_LEVEL': q('-Onone'),
                    'SWIFT_ACTIVE_COMPILATION_CONDITIONS': q('DEBUG $(inherited)'),
                    'DEBUG_INFORMATION_FORMAT': q('dwarf-with-dsym'), 'ONLY_ACTIVE_ARCH': 'YES',
                    'ENABLE_USER_SCRIPT_SANDBOXING': 'NO', **extra}
        build = obj('config:' + name, 'XCBuildConfiguration', name=q('Debug'),
                    buildSettings='{' + ' '.join(k + ' = ' + v + ';' for k, v in settings.items()) + '}')
        return obj('configs:' + name, 'XCConfigurationList', buildConfigurations=arr([build]),
                   defaultConfigurationIsVisible='0', defaultConfigurationName=q('Debug'))
    source = obj('source', 'PBXFileReference', lastKnownFileType=q('sourcecode.swift'),
                 path=q('PreviewTests.swift'), sourceTree=q('<group>'))
    build_source = obj('build-source', 'PBXBuildFile', fileRef=source)
    sources = obj('sources', 'PBXSourcesBuildPhase', buildActionMask='2147483647',
                  files=arr([build_source]), runOnlyForDeploymentPostprocessing='0')
    frameworks = obj('frameworks', 'PBXFrameworksBuildPhase', buildActionMask='2147483647',
                     files='()', runOnlyForDeploymentPostprocessing='0')
    fixture = obj('fixture', 'PBXFileReference', lastKnownFileType=q('file'), path=q('browser-compat.mp4'), sourceTree=q('<group>'))
    build_fixture = obj('build-fixture', 'PBXBuildFile', fileRef=fixture)
    resources = obj('resources', 'PBXResourcesBuildPhase', buildActionMask='2147483647', files=arr([build_fixture]), runOnlyForDeploymentPostprocessing='0')
    product = obj('product', 'PBXFileReference', explicitFileType=q('wrapper.cfbundle'), includeInIndex='0',
                  path=q(TARGET + '.xctest'), sourceTree=q('BUILT_PRODUCTS_DIR'))
    bundle = ('app.doompile' if target == 'ios' else 'app.doompile.macos') + '.uitests'
    ui = obj('target', 'PBXNativeTarget', name=q(TARGET), productName=q(TARGET), productReference=product,
             productType=q('com.apple.product-type.bundle.ui-testing'),
             buildConfigurationList=configs('target', {'PRODUCT_NAME': q('$(TARGET_NAME)'),
                                                      'PRODUCT_BUNDLE_IDENTIFIER': q(bundle),
                                                      'GENERATE_INFOPLIST_FILE': 'YES', 'CODE_SIGN_STYLE': q('Automatic')}),
             buildPhases=arr([sources, frameworks, resources]), buildRules='()', dependencies='()')
    products = obj('products', 'PBXGroup', children=arr([product]), name=q('Products'), sourceTree=q('<group>'))
    main = obj('main', 'PBXGroup', children=arr([source, fixture, products]), sourceTree=q('<group>'))
    project = obj('project', 'PBXProject', attributes='{LastUpgradeCheck = 2620;}',
                  buildConfigurationList=configs('project', {}), compatibilityVersion=q('Xcode 14.0'),
                  developmentRegion=q('en'), hasScannedForEncodings='0', knownRegions='(en, Base,)',
                  mainGroup=main, productRefGroup=products, projectDirPath=q(''), projectRoot=q(''), targets=arr([ui]))
    path = directory / 'Runner.xcodeproj'
    path.mkdir()
    (path / 'project.pbxproj').write_text('// !$*UTF8*$!\n{ archiveVersion = 1; classes = {}; objectVersion = 56; objects = {\n' +
                                       '\n'.join(key + ' = ' + value for key, value in objects.items()) +
                                       '\n}; rootObject = ' + project + '; }\n')
    schemes = path / 'xcshareddata/xcschemes'
    schemes.mkdir(parents=True)
    reference = (f'<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{ui}" '
                 f'BuildableName="{TARGET}.xctest" BlueprintName="{TARGET}" ReferencedContainer="container:Runner.xcodeproj"/>')
    (schemes / (TARGET + '.xcscheme')).write_text(f'''<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion="2620" version="1.3">
 <BuildAction parallelizeBuildables="NO" buildImplicitDependencies="NO"><BuildActionEntries><BuildActionEntry buildForTesting="YES" buildForRunning="NO" buildForProfiling="NO" buildForArchiving="NO" buildForAnalyzing="YES">{reference}</BuildActionEntry></BuildActionEntries></BuildAction>
 <TestAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv="YES" systemAttachmentLifetime="keepAlways"><Testables><TestableReference skipped="NO">{reference}</TestableReference></Testables></TestAction>
 <AnalyzeAction buildConfiguration="Debug"/>
</Scheme>
''')
    return path


def build_runner(root, target, work, current, destination, before_build):
    project = generate_project(root, target, work / 'Runner')
    derived = work / 'DerivedData'
    command = ['xcodebuild', 'build-for-testing', '-project', str(project), '-scheme', TARGET,
               '-configuration', 'Debug', '-sdk', 'iphonesimulator' if target == 'ios' else 'macosx',
               'ONLY_ACTIVE_ARCH=YES', 'ARCHS=' + current['identity']['architecture'],
               '-destination', destination, '-derivedDataPath', str(derived),
               'CODE_SIGNING_ALLOWED=YES', 'CODE_SIGN_IDENTITY=-', 'CODE_SIGN_ENTITLEMENTS=']
    with (work / 'runner-build.log').open('w') as log:
        before_build()
        subprocess.run(command, cwd=root, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=300)
    return derived / 'Build/Products'


def _runner_root(relative, target):
    parts = Path(relative).parts
    config = 'Debug-iphonesimulator' if target == 'ios' else 'Debug'
    allowed = {TARGET + suffix for suffix in ('-Runner.app', '-Runner.app.dSYM', '.swiftmodule', '.xctest', '.xctest.dSYM')}
    return len(parts) >= 2 and parts[0] == config and parts[1] in allowed


def merge_products(target, old_products, metadata, built, combined):
    old_run = plistlib.loads((old_products / metadata['xctestrun']).read_bytes())
    old_host, _, old_binary = runner_layout(old_products, target, old_run)
    runs = list(built.glob('*.xctestrun'))
    if len(runs) != 1:
        raise ValueError('Standalone runner build must produce exactly one xctestrun')
    new_run = preview.relocate_xctestrun(plistlib.loads(runs[0].read_bytes()), built)
    new_host, _, new_binary = runner_layout(built, target, new_run)
    if old_host.relative_to(old_products) != new_host.relative_to(built):
        raise ValueError('Standalone runner layout differs from the verified shell')
    new_inventory = preview.inventory(built, allow_absolute_internal=True)
    for relative in new_inventory:
        if relative != runs[0].name and not _runner_root(relative, target):
            raise ValueError('Standalone build produced a non-runner product: ' + relative)
    before = preview.inventory(old_products)
    shutil.copytree(old_products, combined, symlinks=True)
    roots = sorted({Path(relative).parts[1] for relative in new_inventory if _runner_root(relative, target)})
    config = 'Debug-iphonesimulator' if target == 'ios' else 'Debug'
    for name in roots:
        destination = combined / config / name
        if destination.is_symlink():
            raise ValueError('Runner replacement root cannot be a symbolic link')
        if destination.is_dir():
            shutil.rmtree(destination)
        elif destination.exists():
            destination.unlink()
        source = built / config / name
        if source.is_dir():
            shutil.copytree(source, destination, symlinks=True)
        else:
            shutil.copy2(source, destination)
    for relative, value in new_inventory.items():
        if 'link' in value and Path(value['link']).is_absolute():
            link = combined / relative
            target_relative = (built / relative).resolve().relative_to(built.resolve())
            if not _runner_root(target_relative.as_posix(), target):
                raise ValueError('Runner link must resolve within runner products')
            link.unlink()
            link.symlink_to(os.path.relpath(combined / target_relative, link.parent))
    after = preview.inventory(combined)
    for relative in set(before) | set(after):
        if not _runner_root(relative, target) and before.get(relative) != after.get(relative):
            raise ValueError('Runner refresh changed a non-runner product: ' + relative)
    preview.validate_xctestrun(old_run, combined, preview.app_paths(combined, target)[0])
    return {'before': preview.digest_file(old_binary), 'after': preview.digest_file(new_binary)}


def sign_runner(target, products, metadata, log_path):
    data = plistlib.loads((products / metadata['xctestrun']).read_bytes())
    host, _, _ = runner_layout(products, target, data)
    with log_path.open('w') as log:
        subprocess.run(['codesign', '--force', '--sign', '-', '--timestamp=none',
                        '--preserve-metadata=identifier,entitlements,flags', str(host)],
                       stdout=log, stderr=subprocess.STDOUT, check=True)
        subprocess.run(['codesign', '--verify', '--deep', '--strict', str(host)],
                       stdout=log, stderr=subprocess.STDOUT, check=True)


def _disjoint(paths):
    for index, first in enumerate(paths):
        for second in paths[index + 1:]:
            if first == second or first.is_relative_to(second) or second.is_relative_to(first):
                raise ValueError('Cache, output, and runner work directories must be disjoint')


def refresh(root, target, cache, output, work, destination, report):
    for path in (cache, output, work, report):
        if path.is_symlink():
            raise ValueError('Runner refresh paths cannot be symbolic links')
    cache, output, work, report = (path.resolve() for path in (cache, output, work, report))
    _disjoint([cache, output, work])
    if report.is_relative_to(cache) or report.is_relative_to(output):
        raise ValueError('Runner report must stay outside immutable caches')
    if output.exists() or report.exists():
        raise ValueError('Runner output and report must be new paths')
    if work.exists() and (not work.is_dir() or any(work.iterdir())):
        raise ValueError('Runner work directory must be empty')
    current = preview.fingerprint(root, target)
    metadata = validate_parent(target, cache, current)
    old_products = cache / 'Products'
    original = preview.inventory(old_products)
    old_app, _, old_binary = preview.app_paths(old_products, target)
    native_hash = preview.digest_file(old_binary)
    app_prefix = old_app.relative_to(old_products).as_posix() + '/'
    app_inventory = {key: value for key, value in original.items() if key.startswith(app_prefix)}
    driver_hash = current['identity']['inputs'][DRIVER]
    if preview.digest_file(root / DRIVER) != driver_hash:
        raise ValueError('Preview driver changed before runner compilation')
    work.mkdir(parents=True, exist_ok=True)
    preview.write_json(work / WORK_MARKER, {'parentKey': metadata['key'], 'cacheKey': current['key']})
    progress = {'schema': 1, 'kind': 'doompile-native-preview-runner-refresh', 'platform': target,
                'parentKey': metadata['key'], 'cacheKey': current['key'], 'runnerBuild': False, 'appBuild': False,
                'status': 'preparing', 'nativeExecutableSHA256Before': native_hash,
                'builderSHA256': preview.digest_file(Path(__file__)),
                'driverSHA256Before': metadata['identity']['inputs'][DRIVER], 'driverSHA256After': driver_hash,
                'buildLog': str(work / 'runner-build.log')}
    preview.write_json(report, progress)
    def before_build():
        progress.update(status='building', runnerBuild=True)
        preview.write_json(report, progress)
    try:
        built = build_runner(root, target, work, current, destination, before_build)
        combined = work / 'CombinedProducts'
        runner_hashes = merge_products(target, old_products, metadata, built, combined)
        sign_runner(target, combined, metadata, work / 'runner-sign.log')
        data = plistlib.loads((combined / metadata['xctestrun']).read_bytes())
        _, _, new_runner_binary = runner_layout(combined, target, data)
        runner_hashes['after'] = preview.digest_file(new_runner_binary)
        if preview.fingerprint(root, target) != current:
            raise ValueError('Native inputs changed during runner compilation')
        if preview.digest_file(Path(__file__)) != progress['builderSHA256']:
            raise ValueError('Runner builder changed during compilation')
        # The native app and every other non-runner product, including linked app
        # frameworks, must survive byte-for-byte. Signing addresses only the runner.
        combined_inventory = preview.inventory(combined)
        for relative in set(original) | set(combined_inventory):
            if not _runner_root(relative, target) and original.get(relative) != combined_inventory.get(relative):
                raise ValueError('Runner signing changed a non-runner product: ' + relative)
        _, empty_bundle, combined_binary = preview.app_paths(combined, target)
        if preview.digest_file(combined_binary) != native_hash:
            raise ValueError('Runner refresh changed the native app executable')
        empty_bundle.mkdir(parents=True, exist_ok=False)
        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='.runner-refresh-', dir=output.parent) as temporary:
            staged = Path(temporary) / 'cache'
            preview.seal(target, combined, staged, current)
            preview.validate_cache(target, staged, current)
            result_products = staged / 'Products'
            result_inventory = preview.inventory(result_products)
            if {key: value for key, value in result_inventory.items() if key.startswith(app_prefix)} != app_inventory:
                raise ValueError('Resealing changed the cached native app or frameworks')
            if preview.digest_file(preview.app_paths(result_products, target)[2]) != native_hash:
                raise ValueError('Resealing changed the native executable')
            if preview.inventory(old_products) != original:
                raise ValueError('Runner refresh mutated its immutable parent')
            staged.rename(output)
        result = {**progress, 'status': 'success', 'runnerBuild': True,
                  'nativeExecutableSHA256': native_hash, 'nativeExecutableSHA256After': native_hash,
                  'appInventorySHA256': preview.digest_json(app_inventory),
                  'runnerBinarySHA256Before': runner_hashes['before'], 'runnerBinarySHA256After': runner_hashes['after'],
                  'cache_dir': str(output), 'buildLog': str(work / 'runner-build.log')}
        preview.write_json(report, result)
        return result
    except (ValueError, OSError, subprocess.SubprocessError, plistlib.InvalidFileException) as error:
        progress.update(status='failed', error=str(error))
        preview.write_json(report, progress)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('refresh',))
    parser.add_argument('platform', choices=('ios', 'macos'))
    parser.add_argument('--cache-dir', type=Path, required=True)
    parser.add_argument('--output-dir', type=Path, required=True)
    parser.add_argument('--work-dir', type=Path, required=True)
    parser.add_argument('--destination', required=True)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    try:
        result = refresh(ROOT, args.platform, args.cache_dir, args.output_dir, args.work_dir, args.destination, args.report)
    except (ValueError, OSError, subprocess.SubprocessError, plistlib.InvalidFileException) as error:
        parser.exit(1, f'Native preview runner refresh failed: {error}\n')
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    main()
