"""Contract checks for reusable native preview shells; no Xcode is needed."""
import importlib.util
import json
from pathlib import Path
import plistlib
import shutil
import tempfile
import unittest
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location('native_preview', Path(__file__).resolve().parents[1] / '.agents/ci/native_preview.py')
preview = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(preview)


class NativePreviewTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name) / 'repo'
        self.root.mkdir()
        self.commit = 'a' * 40
        self.git = patch.object(preview, 'command_output', return_value=self.commit)
        self.git.start()
        self.addCleanup(self.git.stop)
        self.toolchain = {'xcode': 'Xcode 26.2\nBuild version 17C52', 'sdk': 'iphonesimulator',
                          'sdkVersion': '26.2', 'sdkBuild': '23C52', 'hostArchitecture': 'arm64',
                          'macOS': '15.7.2', 'macOSBuild': '24G325', 'cocoaPods': '1.16.2'}
        self.environment = {'DOOMPILE_PREVIEW_UI_TESTS': '1'}
        for name in ('package.json', 'package-lock.json', 'react-native.config.js',
                     '.agents/ci/native_preview.py', 'infra/apple_links.py',
                     'apps/native/PreviewTests.swift', 'apps/native/generate_project.py', 'apps/native/fixtures/browser-compat.mp4',
                     'apps/native/patch_ios_runtime.py', 'apps/native/patch_macos_runtime.py',
                     'apps/native/DPEditor.mm', 'apps/native/NotesStorage.mm',
                     'apps/native/integrate.rb', 'apps/macos/update_configuration.py',
                     'apps/macos/Doompile.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved',
                     'apps/ios/Podfile', 'apps/ios/Podfile.lock', 'apps/ios/generate_project.py',
                     'apps/ios/PrivacyInfo.xcprivacy', 'apps/ios/GigaSearch/PrivacyInfo.xcprivacy',
                     'apps/ios/Doompile/AppDelegate.swift',
                     'apps/ios/Doompile/Assets.xcassets/Contents.json',
                     'apps/macos/Podfile', 'apps/macos/Podfile.lock', 'apps/macos/generate_project.py',
                     'apps/macos/Doompile/DoompileApp.swift',
                     'apps/macos/Doompile/Assets.xcassets/Contents.json',
                     'packages/design/BrandAssets.xcassets/Contents.json',
                     'packages/app/App.tsx', 'packages/editor/src/editor.ts',
                     'packages/editor/src/editor.css', 'packages/design/tokens.json',
                     'index.js', 'babel.config.js', 'metro.config.js'):
            self.write(name, name)

    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        return path

    def fingerprint(self, target='ios', **kwargs):
        return preview.fingerprint(self.root, target, arch='arm64', toolchain=self.toolchain,
                                   environment=self.environment, **kwargs)

    def make_products(self, target='ios'):
        products = self.root / ('build-' + target) / 'Products'
        config = 'Debug-iphonesimulator' if target == 'ios' else 'Debug'
        app = products / config / 'Doompile.app'
        resources = app if target == 'ios' else app / 'Contents/Resources'
        bundle = resources / 'Bundle'
        bundle.mkdir(parents=True)
        (bundle / 'main.jsbundle').write_text('old JS must never survive in shell cache')
        (bundle / 'obsolete.png').write_text('old asset')
        info = app / ('Info.plist' if target == 'ios' else 'Contents/Info.plist')
        info.write_bytes(plistlib.dumps({'CFBundleIdentifier': 'app.doompile' if target == 'ios' else 'app.doompile.macos',
                                         'CFBundleExecutable': 'Doompile',
                                         'DoompileBuildCommit': preview.SHELL_STAMP}))
        binary = app / ('Doompile' if target == 'ios' else 'Contents/MacOS/Doompile')
        binary.parent.mkdir(parents=True, exist_ok=True)
        binary.write_text('unchanged native executable')
        binary.chmod(0o755)
        runner = products / config / 'DoompileUITests-Runner.app'
        test = runner / ('PlugIns' if target == 'ios' else 'Contents/PlugIns') / 'DoompileUITests.xctest'
        test.mkdir(parents=True)
        (test / 'driver').write_text('standalone UI driver')
        data = {'DoompileUITests': {
            'TestBundlePath': str(test), 'TestHostPath': str(runner),
            'UITargetAppPath': str(app), 'DependentProductPaths': [str(app), str(runner)],
            'EnvironmentVariables': {'DYLD_FRAMEWORK_PATH': str(products / config) + ':__PLATFORMS__/SDK.frameworks'},
        }, '__xctestrun_metadata__': {'FormatVersion': 1}}
        (products / 'Doompile_iphonesimulator26.2-arm64.xctestrun').write_bytes(plistlib.dumps(data))
        return products

    def make_bundle(self, target='ios'):
        directory = self.root / ('bundle-' + target)
        directory.mkdir()
        (directory / 'main.jsbundle').write_text('current JS and editor')
        (directory / 'main.jsbundle.map').write_text('current source map')
        assets = directory / 'assets'
        assets.mkdir()
        (assets / 'new.png').write_text('current image')
        contents = preview.inventory(directory)
        preview.write_json(directory / preview.BUNDLE_MANIFEST, {
            'schema': preview.SCHEMA, 'kind': preview.BUNDLE_KIND, 'platform': target,
            'source': preview.source_identity(self.root),
            'bundleSHA256': preview.digest_json(contents), 'files': contents,
        })
        return directory

    def make_cache(self, target='ios'):
        products = self.make_products(target)
        cache = self.root / ('cache-' + target)
        current = self.fingerprint(target)
        preview.seal(target, products, cache, current)
        return cache, current

    def test_js_editor_and_generated_metadata_do_not_rebuild_native_shell(self):
        before = self.fingerprint()
        for name in ('packages/app/App.tsx', 'packages/editor/src/editor.ts',
                     'packages/editor/src/editor.css', 'index.js',
                     'apps/ios/Doompile/Info.plist', 'apps/ios/Doompile/App.entitlements',
                     'apps/ios/Doompile/Bundle/main.jsbundle',
                     'apps/ios/.build/privacy/PrivacyInfo.xcprivacy',
                     'apps/ios/Doompile.xcodeproj/project.pbxproj'):
            self.write(name, 'changed')
        self.assertEqual(before, self.fingerprint())

    def test_native_dependencies_assets_hosts_and_driver_invalidate_shell(self):
        before = self.fingerprint()['key']
        names = ('package-lock.json', 'react-native.config.js', 'apps/ios/Podfile.lock',
                 'apps/native/PreviewTests.swift', 'apps/native/DPEditor.mm',
                 'apps/native/generate_project.py', 'apps/native/patch_ios_runtime.py',
                 'apps/ios/Doompile/AppDelegate.swift',
                 'apps/ios/PrivacyInfo.xcprivacy', 'apps/ios/GigaSearch/PrivacyInfo.xcprivacy',
                 'apps/ios/Doompile/Assets.xcassets/Contents.json',
                 'packages/design/BrandAssets.xcassets/Contents.json')
        for name in names:
            with self.subTest(name=name):
                path = self.root / name
                original = path.read_text()
                path.write_text('changed')
                self.assertNotEqual(before, self.fingerprint()['key'])
                path.write_text(original)

    def test_artifact_collection_workflow_and_cli_do_not_invalidate_native_shell(self):
        before = {target: self.fingerprint(target) for target in ('ios', 'macos')}
        for name in ('.github/workflows/native-preview.yml', 'scripts/native-preview.py'):
            self.write(name, 'changed evidence artifact collection')
        for target in ('ios', 'macos'):
            self.assertEqual(before[target], self.fingerprint(target))

    def test_runtime_patch_invalidates_only_the_shell_that_applies_it(self):
        platforms = ('ios', 'macos')
        before = {target: self.fingerprint(target)['key'] for target in platforms}
        for target in platforms:
            path = self.root / f'apps/native/patch_{target}_runtime.py'
            original = path.read_bytes()
            path.write_bytes(b'changed platform patch')
            for platform in platforms:
                with self.subTest(patch=target, shell=platform):
                    self.assertEqual(self.fingerprint(platform)['key'] != before[platform], platform == target)
            path.write_bytes(original)
        self.write('apps/native/prepare.py', 'shared build change')
        for target in platforms:
            self.assertNotEqual(before[target], self.fingerprint(target)['key'])

    def test_watch_inputs_and_watch_theme_invalidate_only_the_ios_shell(self):
        ios = self.fingerprint()['key']
        mac = self.fingerprint('macos')['key']
        for name in ('apps/watch/DoompileWatch/DoompileWatchApp.swift',
                     'apps/watch/DoompileWatchWidgets/MeetingRecordingWidget.swift',
                     'apps/watch/DoompileWatch/Assets.xcassets/Contents.json'):
            with self.subTest(name=name):
                path = self.write(name, 'Watch native source')
                self.assertNotEqual(ios, self.fingerprint()['key'])
                self.assertEqual(mac, self.fingerprint('macos')['key'])
                path.unlink()
        self.write('apps/watch/WatchUITests.swift', 'independent Watch test selector')
        self.assertEqual(ios, self.fingerprint()['key'])
        self.write('apps/watch/DoompileWatch/Info.plist', 'generated commit metadata')
        self.assertEqual(ios, self.fingerprint()['key'])
        self.write('packages/design/tokens.json', 'new Watch accent')
        self.assertEqual(ios, self.fingerprint()['key'])
        self.assertEqual(mac, self.fingerprint('macos')['key'])
        self.write('apps/watch/DoompileWatch/Assets.xcassets/RecordingAccent.colorset/Contents.json', 'generated new Watch accent')
        self.assertNotEqual(ios, self.fingerprint()['key'])
        self.assertEqual(mac, self.fingerprint('macos')['key'])

    def test_safari_search_sources_and_resources_invalidate_only_ios_shell(self):
        ios = self.fingerprint()['key']
        mac = self.fingerprint('macos')['key']
        for name in ('apps/native/DPAgenticSearch.mm',
                     'apps/ios/GigaSearch/SafariWebExtensionHandler.swift',
                     'apps/ios/GigaSearch/Resources/manifest.json',
                     'apps/ios/GigaSearch/Resources/rules/search.json',
                     'apps/ios/GigaSearch/Resources/options.html'):
            with self.subTest(name=name):
                path = self.write(name, 'Safari search native input')
                self.assertNotEqual(ios, self.fingerprint()['key'])
                self.assertEqual(mac, self.fingerprint('macos')['key'])
                path.unlink()
        self.write('apps/ios/GigaSearch/Info.plist', 'generated commit metadata')
        self.write('apps/ios/GigaSearch/test/handoff.spec.mjs', 'independent browser probe')
        self.write('apps/ios/GigaSearch/playwright.config.mjs', 'independent browser config')
        self.assertEqual(ios, self.fingerprint()['key'])
        self.assertEqual(mac, self.fingerprint('macos')['key'])

    def test_only_mac_overrides_the_project_entitlements(self):
        self.assertNotIn('CODE_SIGN_ENTITLEMENTS', self.fingerprint()['identity']['buildSettings'])
        self.assertEqual(self.fingerprint('macos')['identity']['buildSettings']['CODE_SIGN_ENTITLEMENTS'], '')

    def test_fingerprint_is_relocatable_and_includes_toolchain_and_instance(self):
        before = self.fingerprint()
        other = Path(self.temporary.name) / 'another-checkout'
        shutil.copytree(self.root, other)
        relocated = preview.fingerprint(other, 'ios', arch='arm64', toolchain=self.toolchain,
                                        environment=self.environment)
        self.assertEqual(before, relocated)
        self.toolchain['sdkBuild'] = 'different SDK'
        self.assertNotEqual(before, self.fingerprint())
        self.environment['DOOMPILE_PUBLIC_URL'] = 'https://example.test'
        changed = self.fingerprint()
        self.assertNotEqual(before, changed)
        self.assertNotIn('https://example.test', json.dumps(changed))

    def test_preview_rejects_release_configuration_and_missing_preview_driver_mode(self):
        with self.assertRaisesRegex(ValueError, 'Debug'):
            self.fingerprint(configuration='Release')
        self.environment.clear()
        with self.assertRaisesRegex(ValueError, 'DOOMPILE_PREVIEW_UI_TESTS'):
            self.fingerprint()

    def test_source_directory_links_cannot_hide_native_or_bundle_inputs(self):
        outside = Path(self.temporary.name) / 'external-assets'
        outside.mkdir()
        (outside / 'icon.svg').write_text('native image')
        linked = self.root / 'packages/design/BrandAssets.xcassets/external.imageset'
        linked.symlink_to(outside, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'symbolic links'):
            self.fingerprint()
        with self.assertRaisesRegex(ValueError, 'symbolic links'):
            preview.source_identity(self.root)

    def test_sealed_products_relocate_without_old_js(self):
        cache, current = self.make_cache()
        moved = self.root / 'relocated-cache'
        cache.rename(moved)
        metadata, _ = preview.validate_cache('ios', moved, current)
        products = moved / 'Products'
        self.assertFalse((products / 'Debug-iphonesimulator/Doompile.app/Bundle').exists())
        run = products / metadata['xctestrun']
        self.assertNotIn(str(self.root), run.read_text())
        self.assertIn('__TESTROOT__', run.read_text())

    def test_xctestrun_supports_testhost_macro(self):
        products = self.make_products('macos')
        run = next(products.glob('*.xctestrun'))
        data = plistlib.loads(run.read_bytes())
        data['DoompileUITests']['TestBundlePath'] = '__TESTHOST__/Contents/PlugIns/DoompileUITests.xctest'
        run.write_bytes(plistlib.dumps(data))
        preview.seal('macos', products, self.root / 'mac-cache', self.fingerprint('macos'))

    def test_warm_preview_uses_current_bundle_preserves_shell_and_signs_app(self):
        for target in ('ios', 'macos'):
            with self.subTest(target=target):
                cache, current = self.make_cache(target)
                before = preview.inventory(cache)
                bundle = self.make_bundle(target)
                output = self.root / ('preview-output-' + target)
                with patch.object(preview.subprocess, 'run') as run:
                    result = preview.hydrate(self.root, target, cache, bundle, output, current)
                self.assertEqual(preview.inventory(cache), before)
                app, resources, binary = preview.app_paths(output, target)
                self.assertEqual((resources / 'main.jsbundle').read_text(), 'current JS and editor')
                self.assertTrue((resources / 'assets/new.png').exists())
                self.assertFalse((resources / 'obsolete.png').exists())
                self.assertEqual(binary.read_text(), 'unchanged native executable')
                self.assertEqual(run.call_count, 2)
                self.assertIn('--preserve-metadata=identifier,entitlements,flags', run.call_args_list[0].args[0])
                self.assertEqual(run.call_args_list[1].args[0][:4], ['codesign', '--verify', '--deep', '--strict'])
                provenance = json.loads(Path(result['provenance']).read_text())
                self.assertEqual(provenance['source']['commit'], self.commit)
                self.assertEqual(provenance['cachedShellManifestSHA256'], preview.digest_file(cache / 'manifest.json'))
                self.assertEqual(provenance['nativeExecutableSHA256'], preview.digest_file(binary))
                self.assertTrue(Path(result['xctestrun']).is_file())

    def test_cache_rejects_native_changes_and_product_tampering(self):
        cache, current = self.make_cache()
        self.write('apps/native/PreviewTests.swift', 'new native UI driver')
        with self.assertRaisesRegex(ValueError, 'inputs changed'):
            preview.validate_cache('ios', cache, self.fingerprint())
        (cache / 'Products/Debug-iphonesimulator/Doompile.app/Doompile').write_text('tampered')
        with self.assertRaisesRegex(ValueError, 'manifest'):
            preview.validate_cache('ios', cache, current)

    def test_bundle_rejects_stale_sources_commit_or_modified_assets(self):
        bundle = self.make_bundle()
        self.write('packages/app/App.tsx', 'new current app')
        with self.assertRaisesRegex(ValueError, 'stale'):
            preview.validate_bundle(self.root, 'ios', bundle)
        self.write('packages/app/App.tsx', 'packages/app/App.tsx')
        self.git.stop()
        with patch.object(preview, 'command_output', return_value='b' * 40):
            with self.assertRaisesRegex(ValueError, 'stale'):
                preview.validate_bundle(self.root, 'ios', bundle)
        self.git.start()
        (bundle / 'assets/new.png').write_text('mutated')
        with self.assertRaisesRegex(ValueError, 'provenance'):
            preview.validate_bundle(self.root, 'ios', bundle)

    def test_source_provenance_includes_design_dist_but_ignores_regenerated_editor_dist(self):
        before = preview.source_identity(self.root)
        self.write('packages/editor/dist/bundle.generated.ts', 'regenerated editor output')
        self.assertEqual(before, preview.source_identity(self.root))
        self.write('packages/design/dist/wordmark.png', 'new imported image')
        self.assertNotEqual(before, preview.source_identity(self.root))
        before = preview.source_identity(self.root)
        self.write('packages/shared/helpers.ts', 'export const value = 1')
        self.assertNotEqual(before, preview.source_identity(self.root))

    def test_failed_validation_does_not_sign_or_change_existing_output(self):
        cache, current = self.make_cache()
        bundle = self.make_bundle()
        self.write('packages/editor/src/editor.ts', 'new editor')
        output = self.root / 'untouched-output'
        with patch.object(preview.subprocess, 'run') as run:
            with self.assertRaisesRegex(ValueError, 'stale'):
                preview.hydrate(self.root, 'ios', cache, bundle, output, current)
        run.assert_not_called()
        self.assertFalse(output.exists())

    def test_seal_refuses_release_app_and_existing_cache(self):
        products = self.make_products()
        info = products / 'Debug-iphonesimulator/Doompile.app/Info.plist'
        original = info.read_bytes()
        data = plistlib.loads(original)
        data['DoompileBuildCommit'] = self.commit
        info.write_bytes(plistlib.dumps(data))
        cache = self.root / 'cache'
        with self.assertRaisesRegex(ValueError, 'not a release'):
            preview.seal('ios', products, cache, self.fingerprint())
        info.write_bytes(original)
        preview.seal('ios', products, cache, self.fingerprint())
        with self.assertRaisesRegex(ValueError, 'immutable'):
            preview.seal('ios', products, cache, self.fingerprint())

    def test_product_links_cannot_escape_but_internal_absolute_links_relocate(self):
        products = self.make_products()
        external = self.write('outside-secret', 'must not be copied')
        link = products / 'external'
        link.symlink_to(external)
        cache = self.root / 'cache'
        with self.assertRaisesRegex(ValueError, 'escapes'):
            preview.seal('ios', products, cache, self.fingerprint())
        link.unlink()
        link.symlink_to(products / 'Debug-iphonesimulator/Doompile.app/Doompile')
        current = self.fingerprint()
        preview.seal('ios', products, cache, current)
        preview.validate_cache('ios', cache, current)
        cached_link = cache / 'Products/external'
        self.assertFalse(Path(cached_link.readlink()).is_absolute())
        self.assertEqual(cached_link.read_text(), 'unchanged native executable')

    def test_xctestrun_cannot_target_other_app_or_escape_products(self):
        products = self.make_products()
        run = next(products.glob('*.xctestrun'))
        original = run.read_bytes()
        for path in ('__TESTROOT__/../../outside.app', '__TESTROOT__/Debug-iphonesimulator/DoompileUITests-Runner.app'):
            with self.subTest(path=path):
                data = plistlib.loads(original)
                data['DoompileUITests']['UITargetAppPath'] = path
                run.write_bytes(plistlib.dumps(data))
                with self.assertRaises(ValueError):
                    preview.seal('ios', products, self.root / 'cache', self.fingerprint())

    def test_bundle_build_runs_editor_and_metro_only_and_replaces_old_assets(self):
        destination = self.make_bundle()
        def run(command, **_kwargs):
            if command[0] == 'node':
                output = Path(command[command.index('--bundle-output') + 1])
                output.write_text('newly bundled JS')
                Path(command[command.index('--sourcemap-output') + 1]).write_text('source map')
        with patch.object(preview.subprocess, 'run', side_effect=run) as subprocess_run:
            result = preview.bundle(self.root, 'ios', destination)
        self.assertEqual(subprocess_run.call_count, 2)
        self.assertEqual(subprocess_run.call_args_list[0].args[0], ['npm', 'run', 'editor:build'])
        self.assertNotIn('prepare.py', str(subprocess_run.call_args_list))
        self.assertEqual((destination / 'main.jsbundle').read_text(), 'newly bundled JS')
        self.assertFalse((destination / 'assets/new.png').exists())
        self.assertEqual(result['source_commit'], self.commit)
        preview.validate_bundle(self.root, 'ios', destination)


if __name__ == '__main__':
    unittest.main()
