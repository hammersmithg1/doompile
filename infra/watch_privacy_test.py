"""Watch-owned required-reason declaration and generated resource placement."""
import hashlib
import importlib.util
import os
from pathlib import Path
import plistlib
import re
import shutil
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / 'apps/watch/DoompileWatch/PrivacyInfo.xcprivacy'
SPEC = importlib.util.spec_from_file_location('watch_privacy_generator', ROOT / 'apps/native/generate_project.py')
generator = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(generator)


class WatchPrivacyTests(unittest.TestCase):
    def test_declares_only_watch_owned_user_defaults_reason(self):
        self.assertEqual(plistlib.loads(MANIFEST.read_bytes()), {
            'NSPrivacyAccessedAPITypes': [{
                'NSPrivacyAccessedAPIType': 'NSPrivacyAccessedAPICategoryUserDefaults',
                'NSPrivacyAccessedAPITypeReasons': ['CA92.1'],
            }],
        })

    def test_generated_project_copies_manifest_into_watch_app_only(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'apps/ios/Doompile').mkdir(parents=True)
            shutil.copyfile(ROOT / 'apps/ios/PrivacyInfo.xcprivacy', root / 'apps/ios/PrivacyInfo.xcprivacy')
            search = root / 'apps/ios/GigaSearch/Resources'
            search.mkdir(parents=True)
            (search / 'manifest.json').write_text('{}')
            shutil.copytree(ROOT / 'apps/watch/DoompileWatch/Assets.xcassets', root / 'apps/watch/DoompileWatch/Assets.xcassets')
            shutil.copyfile(MANIFEST, root / 'apps/watch/DoompileWatch/PrivacyInfo.xcprivacy')
            shutil.copyfile(ROOT / 'package.json', root / 'package.json')
            with patch.object(generator, 'REPO', root), patch.dict(os.environ, {
                'DOOMPILE_BUILD_COMMIT': 'watch-privacy-resource-test',
                'DOOMPILE_PUBLIC_URL': '', 'DOOMPILE_PREVIOUS_PUBLIC_URL': '',
            }):
                generator.generate('ios')
            source = (root / 'apps/ios/Doompile.xcodeproj/project.pbxproj').read_text()
            objects = dict(re.findall(r'^([A-F0-9]{24}) = (.*)$', source, re.M))
            def identifier(name):
                return hashlib.sha1(('ios:' + name).encode()).hexdigest()[:24].upper()
            reference = identifier('file:../watch/DoompileWatch/PrivacyInfo.xcprivacy')
            build_file = identifier('build:resources:watch' + reference)
            self.assertIn('path = "../watch/DoompileWatch/PrivacyInfo.xcprivacy";', objects[reference])
            self.assertIn('fileRef = ' + reference + ';', objects[build_file])
            self.assertIn(build_file, objects[identifier('resources:watch')])
            self.assertNotIn(build_file, objects[identifier('resources:app')])
            self.assertEqual(source.count('fileRef = ' + reference + ';'), 1)


if __name__ == '__main__':
    unittest.main()
