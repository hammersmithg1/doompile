import importlib.util
import os
from pathlib import Path
import plistlib
import tempfile
import unittest
from unittest.mock import patch
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('preview_project_generator', ROOT / 'apps/native/generate_project.py')
generator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(generator)


class PreviewProjectTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        (self.root / 'apps/ios/Doompile').mkdir(parents=True)
        (self.root / 'apps/macos/Doompile').mkdir(parents=True)
        (self.root / 'apps/macos/update_configuration.py').write_bytes((ROOT / 'apps/macos/update_configuration.py').read_bytes())
        (self.root / 'apps/ios/PrivacyInfo.xcprivacy').write_bytes((ROOT / 'apps/ios/PrivacyInfo.xcprivacy').read_bytes())
        search_resources = self.root / 'apps/ios/GigaSearch/Resources'
        search_resources.mkdir(parents=True)
        (search_resources / 'manifest.json').write_text('{"manifest_version":3}')
        (search_resources / 'rules').mkdir()
        (search_resources / 'rules/search.json').write_text('[]')
        (self.root / 'packages/design/dist').mkdir(parents=True)
        (self.root / 'packages/design/dist/app-1024.png').write_bytes(b'icon')
        for asset in ('Contents.json', 'AppIcon.appiconset/Contents.json', 'AppIcon.appiconset/app-1024.png', 'RecordingAccent.colorset/Contents.json'):
            path = self.root / 'apps/watch/DoompileWatch/Assets.xcassets' / asset
            path.parent.mkdir(parents=True, exist_ok=True); path.write_bytes(b'generated asset')
        (self.root / 'package.json').write_text('{"version":"2.0.0"}')
        patches = [patch.object(generator, 'REPO', self.root), patch.dict(os.environ, {
            'DOOMPILE_BUILD_COMMIT': 'test', 'DOOMPILE_PUBLIC_URL': '',
            'DOOMPILE_PREVIOUS_PUBLIC_URL': '', 'DOOMPILE_PREVIEW_UI_TESTS': '1',
        })]
        for item in patches:
            item.start(); self.addCleanup(item.stop)

    def test_preview_driver_is_opt_in_and_release_keeps_full_driver(self):
        generator.generate('ios')
        project = self.root / 'apps/ios/Doompile.xcodeproj/project.pbxproj'
        self.assertIn('../native/PreviewTests.swift', project.read_text())
        self.assertIn('../native/fixtures/browser-compat.mp4', project.read_text())
        self.assertNotIn('../native/NotesTests.swift', project.read_text())
        os.environ.pop('DOOMPILE_PREVIEW_UI_TESTS')
        generator.generate('ios')
        self.assertIn('../native/NotesTests.swift', project.read_text())
        self.assertNotIn('../native/PreviewTests.swift', project.read_text())
        self.assertNotIn('../native/fixtures/browser-compat.mp4', project.read_text())

    def test_watch_companion_widget_and_real_ui_test_are_distinct_targets(self):
        generator.generate('ios')
        source = (self.root / 'apps/ios/Doompile.xcodeproj/project.pbxproj').read_text()
        for name in ('DoompileWatch', 'DoompileWatchWidgets', 'DoompileWatchUITests'):
            self.assertIn('name = "' + name + '";', source)
        self.assertIn('productType = "com.apple.product-type.app-extension"', source)
        self.assertIn('name = "Embed Watch Content"', source)
        self.assertIn('name = "Embed Watch Widgets"', source)
        scheme = ElementTree.parse(self.root / 'apps/ios/Doompile.xcodeproj/xcshareddata/xcschemes/DoompileWatch.xcscheme')
        self.assertEqual(scheme.find('.//TestableReference/BuildableReference').attrib['BlueprintName'], 'DoompileWatchUITests')
        self.assertEqual(scheme.find('.//BuildActionEntry/BuildableReference').attrib['BlueprintName'], 'DoompileWatch')
        phone = plistlib.loads((self.root / 'apps/ios/Doompile/Info.plist').read_bytes())
        watch = plistlib.loads((self.root / 'apps/watch/DoompileWatch/Info.plist').read_bytes())
        widget = plistlib.loads((self.root / 'apps/watch/DoompileWatchWidgets/Info.plist').read_bytes())
        self.assertEqual(phone['UIBackgroundModes'], ['audio'])
        self.assertEqual(phone['CFBundleURLTypes'], [{'CFBundleURLName': 'app.doompile', 'CFBundleURLSchemes': ['doompile']}])
        self.assertTrue(phone['NSMicrophoneUsageDescription'])
        self.assertTrue(watch['WKApplication'])
        self.assertTrue(watch['WKRunsIndependentlyOfCompanionApp'])
        self.assertEqual(watch['WKCompanionAppBundleIdentifier'], 'app.doompile')
        self.assertEqual(watch['UIBackgroundModes'], ['audio'])
        self.assertEqual(watch['CFBundleURLTypes'], [{'CFBundleURLName': 'app.doompile.watchkitapp',
                                                      'CFBundleTypeRole': 'Editor', 'CFBundleURLSchemes': ['doompile-watch']}])
        self.assertNotIn('CFBundleURLTypes', widget)
        self.assertEqual(widget['NSExtension']['NSExtensionPointIdentifier'], 'com.apple.widgetkit-extension')
        self.assertNotIn('NSMicrophoneUsageDescription', widget)

    def test_safari_search_is_an_embedded_independent_extension_with_root_manifest(self):
        generator.generate('ios')
        source = (self.root / 'apps/ios/Doompile.xcodeproj/project.pbxproj').read_text()
        self.assertIn('name = "DoompileGigaSearch";', source)
        self.assertIn('path = "DoompileGigaSearch.appex";', source)
        self.assertIn('name = "Embed GigaChat Search";', source)
        self.assertIn('PRODUCT_BUNDLE_IDENTIFIER = "app.doompile.safari";', source)
        self.assertIn('PROVISIONING_PROFILE_SPECIFIER = "$(DOOMPILE_PROFILE_SAFARI)";', source)
        self.assertIn('path = "GigaSearch/Resources/manifest.json";', source)
        self.assertIn('path = "GigaSearch/Resources/rules";', source)
        self.assertNotIn('path = "GigaSearch/Resources";', source)
        search = plistlib.loads((self.root / 'apps/ios/GigaSearch/Info.plist').read_bytes())
        self.assertEqual(search['CFBundleDisplayName'], 'Agentic Search')
        self.assertEqual(search['CFBundlePackageType'], 'XPC!')
        self.assertEqual(search['DoompileBuildCommit'], 'test')
        self.assertEqual(search['CFBundleVersion'], '$(CURRENT_PROJECT_VERSION)')
        self.assertEqual(search['NSExtension'], {
            'NSExtensionPointIdentifier': 'com.apple.Safari.web-extension',
            'NSExtensionPrincipalClass': '$(PRODUCT_MODULE_NAME).SafariWebExtensionHandler',
        })
        for private_key in ('DoompileKeychainGroup', 'NSMicrophoneUsageDescription', 'CFBundleURLTypes'):
            self.assertNotIn(private_key, search)

    def test_missing_search_manifest_prevents_generating_an_unusable_extension(self):
        (self.root / 'apps/ios/GigaSearch/Resources/manifest.json').unlink()
        with self.assertRaisesRegex(ValueError, 'Missing Safari search extension manifest'):
            generator.generate('ios')

    def test_macos_reuses_search_resources_in_its_own_sandboxed_extension(self):
        generator.generate('macos')
        source = (self.root / 'apps/macos/Doompile.xcodeproj/project.pbxproj').read_text()
        self.assertIn('PRODUCT_BUNDLE_IDENTIFIER = "app.doompile.macos.safari";', source)
        self.assertIn('path = "../ios/GigaSearch/Resources/manifest.json";', source)
        self.assertIn('path = "../ios/GigaSearch/SafariWebExtensionHandler.swift";', source)
        self.assertIn('path = "../native/DPAgenticSearch.mm";', source)
        self.assertIn('-framework SafariServices', source)
        self.assertIn('DOOMPILE_SEARCH_APP_GROUP = "group.app.doompile";', source)
        self.assertIn('name = "Embed GigaChat Search";', source)
        self.assertNotIn('DOOMPILE_PROFILE_SAFARI', source)
        entitlements = plistlib.loads((self.root / 'apps/macos/GigaSearch/GigaSearch.entitlements').read_bytes())
        self.assertEqual(entitlements['com.apple.security.application-groups'], ['$(DOOMPILE_SEARCH_APP_GROUP)'])
        self.assertTrue(entitlements['com.apple.security.app-sandbox'])
        self.assertTrue(entitlements['com.apple.security.network.client'])
        info = plistlib.loads((self.root / 'apps/macos/GigaSearch/Info.plist').read_bytes())
        self.assertEqual(info['NSExtension']['NSExtensionPointIdentifier'], 'com.apple.Safari.web-extension')
        self.assertEqual(info['CFBundleDisplayName'], 'Agentic Search')
        self.assertEqual(info['DoompileAppGroup'], '$(DOOMPILE_SEARCH_APP_GROUP)')
        self.assertNotIn('ITSAppUsesNonExemptEncryption', info)

    def test_developer_id_host_keeps_existing_unsandboxed_storage_while_extension_stays_sandboxed(self):
        with patch.dict(os.environ, {'DOOMPILE_MACOS_HOST_SANDBOX': '0', 'DOOMPILE_MACOS_SEARCH_APP_GROUP': 'TESTTEAM.group.app.doompile'}):
            generator.generate('macos')
        host = plistlib.loads((self.root / 'apps/macos/Doompile/App.entitlements').read_bytes())
        extension = plistlib.loads((self.root / 'apps/macos/GigaSearch/GigaSearch.entitlements').read_bytes())
        self.assertNotIn('com.apple.security.app-sandbox', host)
        self.assertTrue(extension['com.apple.security.app-sandbox'])
        self.assertEqual(host['com.apple.security.application-groups'], extension['com.apple.security.application-groups'])
        info = plistlib.loads((self.root / 'apps/macos/Doompile/Info.plist').read_bytes())
        self.assertEqual(info['DoompileAppGroup'], '$(DOOMPILE_SEARCH_APP_GROUP)')
        self.assertEqual(host['com.apple.security.application-groups'], [info['DoompileAppGroup']])
        source = (self.root / 'apps/macos/Doompile.xcodeproj/project.pbxproj').read_text()
        self.assertEqual(source.count('DOOMPILE_SEARCH_APP_GROUP = "TESTTEAM.group.app.doompile";'), 4)


if __name__ == '__main__':
    unittest.main()
