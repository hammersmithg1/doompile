"""Runner-only refresh contracts; no Xcode, signing keys, or network needed."""
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch
import xml.etree.ElementTree as ET


SPEC = importlib.util.spec_from_file_location('preview_runner', Path(__file__).resolve().parents[1] / '.agents/ci/preview_runner.py')
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)
preview = runner.preview
FINGERPRINT = preview.fingerprint


class PreviewRunnerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'repo'
        self.root.mkdir()
        selected_seed = patch.dict(os.environ, {'PREVIEW_RUNNER_SEED_KEY': ''})
        selected_seed.start()
        self.addCleanup(selected_seed.stop)
        self.toolchain = {'xcode': 'Xcode 26.2', 'sdkBuild': 'same SDK', 'macOSBuild': 'same host'}
        for name in ('package.json', 'package-lock.json', 'react-native.config.js',
                     '.agents/ci/native_preview.py', 'infra/apple_links.py',
                     runner.DRIVER, 'apps/native/NotesTests.swift', runner.AUDIO_FIXTURE, 'apps/native/DPEditor.mm', 'apps/native/generate_project.py',
                     'apps/ios/Podfile', 'apps/ios/Podfile.lock', 'apps/ios/generate_project.py',
                     'apps/ios/PrivacyInfo.xcprivacy',
                     'apps/ios/Doompile/AppDelegate.swift', 'apps/ios/Doompile/Assets.xcassets/Contents.json',
                     'apps/macos/Podfile', 'apps/macos/Podfile.lock', 'apps/macos/generate_project.py',
                     'apps/macos/update_configuration.py', 'apps/macos/Doompile/DoompileApp.swift',
                     'apps/macos/Doompile/Assets.xcassets/Contents.json',
                     'apps/macos/Doompile.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved',
                     'packages/design/BrandAssets.xcassets/Contents.json', 'packages/design/tokens.json'):
            self.write(name, name)
        self.finger_patch = patch.object(preview, 'fingerprint', side_effect=lambda root, target: self.fingerprint(target))
        self.finger_patch.start()
        self.addCleanup(self.finger_patch.stop)

    def write(self, relative, text):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path

    def fingerprint(self, target):
        return FINGERPRINT(self.root, target, arch='arm64', toolchain=self.toolchain,
                           environment={'DOOMPILE_PREVIEW_UI_TESTS': '1'})

    def make_runner(self, products, target, binary_text='old runner'):
        config = 'Debug-iphonesimulator' if target == 'ios' else 'Debug'
        host = products / config / 'DoompileUITests-Runner.app'
        test = host / ('PlugIns' if target == 'ios' else 'Contents/PlugIns') / 'DoompileUITests.xctest'
        bundle = 'app.doompile' if target == 'ios' else 'app.doompile.macos'
        for path, suffix, executable, text in ((host, '.uitests.xctrunner', 'DoompileUITests-Runner', 'XCTest host'),
                                                (test, '.uitests', 'DoompileUITests', binary_text)):
            info = path / ('Info.plist' if target == 'ios' else 'Contents/Info.plist')
            info.parent.mkdir(parents=True, exist_ok=True)
            info.write_bytes(plistlib.dumps({'CFBundleIdentifier': bundle + suffix, 'CFBundleExecutable': executable}))
            binary = path / (executable if target == 'ios' else 'Contents/MacOS/' + executable)
            binary.parent.mkdir(parents=True, exist_ok=True)
            binary.write_text(text)
            binary.chmod(0o755)
        data = {'DoompileUITests': {'BlueprintName': 'DoompileUITests',
                                  'TestHostPath': str(host),
                                  'TestBundlePath': '__TESTHOST__/' + ('PlugIns/' if target == 'ios' else 'Contents/PlugIns/') + 'DoompileUITests.xctest',
                                  'IsUITestBundle': True}, '__xctestrun_metadata__': {'FormatVersion': 1}}
        (products / 'Runner.xctestrun').write_bytes(plistlib.dumps(data))
        return host, test

    def make_cache(self, target='ios'):
        products = self.root / ('original-products-' + target)
        config = 'Debug-iphonesimulator' if target == 'ios' else 'Debug'
        app = products / config / 'Doompile.app'
        resources = app if target == 'ios' else app / 'Contents/Resources'
        (resources / 'Bundle').mkdir(parents=True)
        (resources / 'Bundle/main.jsbundle').write_text('old bundle removed by seal')
        info = app / ('Info.plist' if target == 'ios' else 'Contents/Info.plist')
        info.write_bytes(plistlib.dumps({'CFBundleIdentifier': 'app.doompile' if target == 'ios' else 'app.doompile.macos',
                                        'CFBundleExecutable': 'Doompile', 'DoompileBuildCommit': preview.SHELL_STAMP}))
        binary = app / ('Doompile' if target == 'ios' else 'Contents/MacOS/Doompile')
        binary.parent.mkdir(parents=True, exist_ok=True)
        binary.write_text('native app must remain identical')
        binary.chmod(0o755)
        framework = products / config / 'Shared.framework'
        framework.mkdir()
        (framework / 'Shared').write_text('linked framework bytes must remain identical')
        links = app / ('Frameworks' if target == 'ios' else 'Contents/Frameworks')
        links.mkdir(parents=True)
        (links / 'Shared.framework').symlink_to(os.path.relpath(framework, links), target_is_directory=True)
        self.make_runner(products, target)
        run = plistlib.loads((products / 'Runner.xctestrun').read_bytes())
        run['DoompileUITests']['UITargetAppPath'] = str(app)
        run['DoompileUITests']['DependentProductPaths'] = [str(app), str(framework)]
        (products / 'Runner.xctestrun').write_bytes(plistlib.dumps(run))
        cache = self.root / ('old-cache-' + target)
        preview.seal(target, products, cache, self.fingerprint(target))
        self.write(runner.DRIVER, 'changed Swift driver')
        return cache

    def fake_build(self, root, target, work, current, destination, before_build):
        before_build()
        products = work / 'BuiltProducts'
        products.mkdir()
        self.make_runner(products, target, 'new runner binary')
        return products

    def refresh(self, target='ios', build=None):
        cache = self.make_cache(target)
        output = self.root / ('new-cache-' + target)
        work = self.root / ('work-' + target)
        report = self.root / ('report-' + target + '.json')
        with patch.object(runner, 'build_runner', side_effect=build or self.fake_build), patch.object(runner, 'sign_runner'):
            result = runner.refresh(self.root, target, cache, output, work, 'platform=' + target, report)
        return cache, output, work, report, result

    def test_refresh_keeps_app_and_linked_frameworks_and_parent_immutable(self):
        for target in ('ios', 'macos'):
            with self.subTest(target=target):
                self.write(runner.DRIVER, 'original Swift driver')
                cache = self.make_cache(target)
                before = preview.inventory(cache)
                output, work, report = (self.root / (name + '-' + target) for name in ('new-cache', 'work', 'report'))
                with patch.object(runner, 'build_runner', side_effect=self.fake_build), patch.object(runner, 'sign_runner'):
                    result = runner.refresh(self.root, target, cache, output, work, 'platform=' + target, report)
                self.assertEqual(preview.inventory(cache), before)
                metadata, _ = preview.validate_cache(target, output, self.fingerprint(target))
                old_products, new_products = cache / 'Products', output / 'Products'
                app, bundle, binary = preview.app_paths(new_products, target)
                self.assertFalse(bundle.exists())
                self.assertEqual(preview.digest_file(binary), preview.digest_file(preview.app_paths(old_products, target)[2]))
                old_files = preview.inventory(old_products)
                new_files = preview.inventory(new_products)
                for key in set(old_files) | set(new_files):
                    if not runner._runner_root(key, target):
                        self.assertEqual(old_files.get(key), new_files.get(key), key)
                self.assertEqual(result['status'], 'success')
                self.assertTrue(result['runnerBuild'])
                self.assertFalse(result['appBuild'])
                self.assertEqual(result['nativeExecutableSHA256Before'], result['nativeExecutableSHA256After'])
                self.assertEqual(result['builderSHA256'], preview.digest_file(Path(runner.__file__)))
                self.assertNotEqual(result['runnerBinarySHA256Before'], result['runnerBinarySHA256After'])
                self.assertEqual(json.loads(report.read_text()), result)
                self.assertEqual(metadata['key'], result['cacheKey'])

    def test_non_test_native_input_changes_rejected_before_compiler(self):
        cache = self.make_cache()
        for relative in ('apps/native/DPEditor.mm', 'apps/native/OtherTests.swift',
                         'apps/ios/Doompile/AppDelegate.swift', 'apps/native/generate_project.py'):
            with self.subTest(input=relative):
                path = self.root / relative
                original = path.read_text() if path.exists() else None
                self.write(relative, 'a non-exempt native edit')
                try:
                    with patch.object(runner, 'build_runner') as build:
                        with self.assertRaisesRegex(ValueError, 'non-test'):
                            runner.refresh(self.root, 'ios', cache, self.root / 'new', self.root / 'work', 'unused', self.root / 'report')
                    build.assert_not_called()
                    self.assertFalse((self.root / 'new').exists())
                    self.assertFalse((self.root / 'work').exists())
                finally:
                    if original is None:
                        path.unlink()
                    else:
                        path.write_text(original)

    def test_notes_only_change_reuses_verified_app(self):
        cache = self.make_cache()
        self.write(runner.DRIVER, runner.DRIVER)
        self.write('apps/native/NotesTests.swift', 'changed full validation tests')
        output, work, report = (self.root / name for name in ('new', 'work', 'report'))
        before = preview.inventory(cache)
        with patch.object(runner, 'build_runner', side_effect=self.fake_build), patch.object(runner, 'sign_runner'):
            result = runner.refresh(self.root, 'ios', cache, output, work, 'unused', report)
        self.assertTrue(result['runnerBuild'])
        self.assertFalse(result['appBuild'])
        self.assertEqual(result['driverSHA256Before'], result['driverSHA256After'])
        self.assertEqual(result['nativeExecutableSHA256Before'], result['nativeExecutableSHA256After'])
        self.assertEqual(preview.inventory(cache), before)
        metadata, _ = preview.validate_cache('ios', output, self.fingerprint('ios'))
        self.assertEqual(metadata['identity']['inputs']['apps/native/NotesTests.swift'],
                         preview.digest_file(self.root / 'apps/native/NotesTests.swift'))

    def test_both_test_source_changes_reuse_verified_app(self):
        cache = self.make_cache('macos')
        self.write('apps/native/NotesTests.swift', 'changed full validation tests')
        output, work, report = (self.root / name for name in ('new', 'work', 'report'))
        before = preview.inventory(cache)
        with patch.object(runner, 'build_runner', side_effect=self.fake_build), patch.object(runner, 'sign_runner'):
            result = runner.refresh(self.root, 'macos', cache, output, work, 'unused', report)
        self.assertNotEqual(result['driverSHA256Before'], result['driverSHA256After'])
        self.assertFalse(result['appBuild'])
        self.assertEqual(result['nativeExecutableSHA256Before'], result['nativeExecutableSHA256After'])
        self.assertEqual(preview.inventory(cache), before)
        preview.validate_cache('macos', output, self.fingerprint('macos'))

    def test_full_validation_driver_cannot_be_selected_for_preview(self):
        cache = self.make_cache()
        current = self.fingerprint('ios')
        current['identity']['driver'] = 'apps/native/NotesTests.swift'
        current['key'] = preview.digest_json(current['identity'])
        with self.assertRaisesRegex(ValueError, 'selected preview driver'):
            runner.validate_parent('ios', cache, current)

    def test_toolchain_or_instance_change_rejected(self):
        cache = self.make_cache()
        current = self.fingerprint('ios')
        for key in ('toolchain', 'instanceSettingsSHA256', 'architecture'):
            with self.subTest(key=key):
                changed = json.loads(json.dumps(current))
                changed['identity'][key] = 'different'
                changed['key'] = preview.digest_json(changed['identity'])
                with self.assertRaisesRegex(ValueError, 'non-test'):
                    runner.validate_parent('ios', cache, changed)

    def test_parent_key_must_match_identity_and_explicit_seed(self):
        cache = self.make_cache()
        with patch.dict(os.environ, {'PREVIEW_RUNNER_SEED_KEY': 'b' * 64}):
            with self.assertRaisesRegex(ValueError, 'explicitly selected'):
                runner.validate_parent('ios', cache, self.fingerprint('ios'))
        data = json.loads((cache / 'manifest.json').read_text())
        data['key'] = 'c' * 64
        (cache / 'manifest.json').write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, 'full identity'):
            runner.validate_parent('ios', cache, self.fingerprint('ios'))

    def test_parent_inventory_tampering_rejected(self):
        cache = self.make_cache()
        preview.app_paths(cache / 'Products', 'ios')[2].write_text('tampered app')
        with self.assertRaisesRegex(ValueError, 'manifest'):
            runner.validate_parent('ios', cache, self.fingerprint('ios'))

    def test_parent_manifest_and_products_roots_cannot_be_symlinks(self):
        cache = self.make_cache()
        original = preview.inventory(cache)
        for name in ('manifest.json', 'Products'):
            with self.subTest(member=name):
                member = cache / name
                saved = self.root / ('saved-' + name)
                member.rename(saved)
                member.symlink_to(saved, target_is_directory=saved.is_dir())
                try:
                    with self.assertRaisesRegex(ValueError, 'root members cannot be symbolic links'):
                        runner.validate_parent('ios', cache, self.fingerprint('ios'))
                finally:
                    member.unlink()
                    saved.rename(member)
        link = self.root / 'parent-cache-link'
        link.symlink_to(cache, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'root members cannot be symbolic links'):
            runner.validate_parent('ios', link, self.fingerprint('ios'))
        self.assertEqual(preview.inventory(cache), original)

    def test_unchanged_xctest_sources_are_not_refreshed(self):
        cache = self.make_cache()
        old = json.loads((cache / 'manifest.json').read_text())
        with self.assertRaisesRegex(ValueError, 'changed XCTest source'):
            runner.validate_parent('ios', cache, {'key': old['key'], 'identity': old['identity']})

    def test_comment_only_driver_may_produce_same_binary(self):
        def unchanged_binary(*args):
            products = self.fake_build(*args)
            data = preview.relocate_xctestrun(plistlib.loads((products / 'Runner.xctestrun').read_bytes()), products)
            runner.runner_layout(products, 'ios', data)[2].write_text('old runner')
            return products
        *_, result = self.refresh(build=unchanged_binary)
        self.assertEqual(result['runnerBinarySHA256Before'], result['runnerBinarySHA256After'])
        self.assertTrue(result['runnerBuild'])

    def test_paths_cannot_alias_or_overwrite_parent(self):
        cache = self.make_cache()
        before = preview.inventory(cache)
        for output in (cache, cache / 'new', self.root):
            with self.subTest(output=output):
                with self.assertRaisesRegex(ValueError, 'disjoint'):
                    runner.refresh(self.root, 'ios', cache, output, self.root / 'work', 'unused', self.root / 'report')
        link = self.root / 'output-link'
        link.symlink_to(cache, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'symbolic links'):
            runner.refresh(self.root, 'ios', cache, link, self.root / 'work', 'unused', self.root / 'report')
        with self.assertRaisesRegex(ValueError, 'outside immutable caches'):
            runner.refresh(self.root, 'ios', cache, self.root / 'new', self.root / 'work', 'unused', cache / 'report')
        self.assertEqual(preview.inventory(cache), before)

    def test_non_runner_build_product_rejected(self):
        def unexpected_app(*args):
            products = self.fake_build(*args)
            (products / 'Debug-iphonesimulator/Doompile.app').mkdir()
            (products / 'Debug-iphonesimulator/Doompile.app/binary').write_text('not permitted')
            return products
        with self.assertRaisesRegex(ValueError, 'non-runner product'):
            self.refresh(build=unexpected_app)
        self.assertFalse((self.root / 'new-cache-ios').exists())
        report = json.loads((self.root / 'report-ios.json').read_text())
        self.assertEqual(report['status'], 'failed')
        self.assertTrue(report['runnerBuild'])
        self.assertFalse(report['appBuild'])

    def test_runner_external_symlink_rejected(self):
        def unsafe_link(*args):
            products = self.fake_build(*args)
            (products / 'Debug-iphonesimulator/DoompileUITests-Runner.app/escape').symlink_to(self.root / 'package.json')
            return products
        with self.assertRaisesRegex(ValueError, 'symlink escapes'):
            self.refresh(build=unsafe_link)

    def test_changed_sources_during_build_rejected(self):
        def change_source(*args):
            products = self.fake_build(*args)
            self.write('apps/native/DPEditor.mm', 'late native change')
            return products
        with self.assertRaisesRegex(ValueError, 'changed during runner compilation'):
            self.refresh(build=change_source)
        self.assertFalse((self.root / 'new-cache-ios').exists())

    def test_compiler_failure_reports_attempt_without_claiming_app_build(self):
        def failure(root, target, work, current, destination, before_build):
            before_build()
            self.assertEqual(json.loads((self.root / 'report-ios.json').read_text())['status'], 'building')
            raise subprocess.CalledProcessError(65, ['xcodebuild'])
        with self.assertRaises(subprocess.CalledProcessError):
            self.refresh(build=failure)
        result = json.loads((self.root / 'report-ios.json').read_text())
        self.assertTrue(result['runnerBuild'])
        self.assertFalse(result['appBuild'])
        self.assertEqual(result['status'], 'failed')

    def test_invalid_test_host_path_rejected(self):
        products = self.root / 'bad-products'
        products.mkdir()
        self.make_runner(products, 'ios')
        data = preview.relocate_xctestrun(plistlib.loads((products / 'Runner.xctestrun').read_bytes()), products)
        data['DoompileUITests']['TestHostPath'] = '__TESTROOT__/Debug/../Doompile.app'
        with self.assertRaisesRegex(ValueError, 'host path'):
            runner.runner_layout(products, 'ios', data)

    def test_missing_runner_host_executable_rejected(self):
        products = self.root / 'missing-executable'
        products.mkdir()
        host, _ = self.make_runner(products, 'ios')
        (host / 'DoompileUITests-Runner').unlink()
        data = preview.relocate_xctestrun(plistlib.loads((products / 'Runner.xctestrun').read_bytes()), products)
        with self.assertRaisesRegex(ValueError, 'Missing independent XCTest executable'):
            runner.runner_layout(products, 'ios', data)

    def test_runner_refresh_allows_only_the_exact_codec_fixture_path(self):
        old = self.fingerprint('ios')
        cache = self.make_cache()
        self.write(runner.AUDIO_FIXTURE, 'different actual browser codec fixture')
        current = self.fingerprint('ios')
        parent = runner.validate_parent('ios', cache, current)
        self.assertEqual(parent['key'], old['key'])
        altered = json.loads(json.dumps(current))
        altered['identity']['inputs']['apps/native/fixtures/another.mp4'] = 'a' * 64
        altered['key'] = preview.digest_json(altered['identity'])
        with self.assertRaisesRegex(ValueError, 'non-test native'):
            runner.validate_parent('ios', cache, altered)

    def test_generated_project_is_single_ui_target_without_app_or_pods(self):
        for target in ('ios', 'macos'):
            with self.subTest(target=target):
                project = runner.generate_project(self.root, target, self.root / ('project-' + target))
                text = (project / 'project.pbxproj').read_text()
                self.assertEqual(text.count('isa = PBXNativeTarget;'), 1)
                for forbidden in ('com.apple.product-type.application', 'PBXTargetDependency', 'TEST_TARGET_NAME', 'Pods', 'Sparkle', 'NotesTests.swift'):
                    self.assertNotIn(forbidden, text)
                self.assertIn('com.apple.product-type.bundle.ui-testing', text)
                self.assertIn('"17.0"' if target == 'ios' else '"14.0"', text)
                self.assertEqual((project.parent / 'PreviewTests.swift').read_text(), (self.root / runner.DRIVER).read_text())
                self.assertEqual((project.parent / 'browser-compat.mp4').read_bytes(), (self.root / runner.AUDIO_FIXTURE).read_bytes())
                self.assertIn('isa = PBXResourcesBuildPhase;', text)
                self.assertIn('browser-compat.mp4', text)
                scheme = ET.parse(project / 'xcshareddata/xcschemes/DoompileUITests.xcscheme').getroot()
                self.assertEqual(scheme.find('BuildAction').attrib['buildImplicitDependencies'], 'NO')
                self.assertTrue(all(ref.attrib['BlueprintName'] == runner.TARGET for ref in scheme.iter('BuildableReference')))

    def test_build_command_only_targets_standalone_ui_runner(self):
        work = self.root / 'build-work'
        work.mkdir()
        before = Mock()
        with patch.object(runner.subprocess, 'run') as run:
            result = runner.build_runner(self.root, 'ios', work, self.fingerprint('ios'), 'platform=iOS Simulator,id=example', before)
        before.assert_called_once()
        command = run.call_args.args[0]
        self.assertEqual(command[:2], ['xcodebuild', 'build-for-testing'])
        self.assertEqual(command[command.index('-scheme') + 1], runner.TARGET)
        self.assertEqual(command[command.index('-sdk') + 1], 'iphonesimulator')
        self.assertNotIn('-workspace', command)
        self.assertEqual(result, work / 'DerivedData/Build/Products')


if __name__ == '__main__':
    unittest.main()
