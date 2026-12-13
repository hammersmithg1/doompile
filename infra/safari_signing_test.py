"""Exercise the release script's real export-profile validation without Apple keys."""
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'apps/ios/scripts/testflight.sh'
PROFILE_CODE = next(block for block in re.findall(r"python3 - <<'PY'\n(.*?)\nPY", SCRIPT.read_text(), re.DOTALL)
                    if block.startswith('import os, plistlib, shutil'))
TARGETS = {'app': 'app.doompile', 'watch-app': 'app.doompile.watchkitapp',
           'watch-widget': 'app.doompile.watchkitapp.widgets', 'safari': 'app.doompile.safari', 'share': 'app.doompile.share'}


class SafariSigningTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        self.home = self.directory / 'runner-home'
        self.environment = {
            'DOOMPILE_SIGNING_DIRECTORY': str(self.directory),
            'DOOMPILE_SIGNING_MODE': 'manual', 'APPLE_TEAM_ID': 'TESTTEAM',
        }
        for target, bundle in TARGETS.items():
            entitlements = {'application-identifier': 'TESTPREFIX.' + bundle}
            if target in ('share', 'safari'):
                entitlements['com.apple.security.application-groups'] = ['group.app.doompile']
            if target == 'app':
                entitlements.update({'com.apple.security.application-groups': ['group.app.doompile'],
                                     'keychain-access-groups': ['TESTPREFIX.app.doompile.shared']})
            profile = {'UUID': target + '-uuid', 'TeamIdentifier': ['TESTTEAM'],
                       'ApplicationIdentifierPrefix': ['TESTPREFIX'], 'Entitlements': entitlements}
            (self.directory / (target + '.plist')).write_bytes(plistlib.dumps(profile))
            (self.directory / (target + '.mobileprovision')).write_bytes(b'test-only profile')

    def export_options(self):
        with patch.dict(os.environ, self.environment), patch.object(Path, 'home', return_value=self.home):
            exec(compile(PROFILE_CODE, str(SCRIPT), 'exec'), {})
        return plistlib.loads((self.directory / 'ExportOptions.plist').read_bytes())

    def test_manual_export_includes_exact_search_profile_without_shared_credentials(self):
        options = self.export_options()
        self.assertEqual(options['provisioningProfiles'], {bundle: target + '-uuid' for target, bundle in TARGETS.items()})
        installed = (self.directory / 'installed-profiles.txt').read_text().splitlines()
        self.assertEqual(len(installed), 5)
        self.assertEqual((self.directory / 'share.uuid').read_text(), 'share-uuid')
        self.assertTrue(all(Path(path).is_file() for path in installed))
        self.assertEqual((self.directory / 'safari.uuid').read_text(), 'safari-uuid')

    def test_export_rejects_profile_for_another_safari_identity(self):
        path = self.directory / 'safari.plist'
        profile = plistlib.loads(path.read_bytes())
        profile['Entitlements']['application-identifier'] = 'TESTPREFIX.app.other.safari'
        path.write_bytes(plistlib.dumps(profile))
        with self.assertRaisesRegex(SystemExit, 'bundle does not match app.doompile.safari'):
            self.export_options()
        self.assertFalse((self.directory / 'ExportOptions.plist').exists())

    def test_share_profile_requires_the_shared_container(self):
        path = self.directory / 'share.plist'
        profile = plistlib.loads(path.read_bytes())
        del profile['Entitlements']['com.apple.security.application-groups']
        path.write_bytes(plistlib.dumps(profile))
        with self.assertRaisesRegex(SystemExit, 'App Group'):
            self.export_options()
        self.assertFalse((self.directory / 'ExportOptions.plist').exists())

    def test_automatic_signing_does_not_require_manual_profiles(self):
        self.environment['DOOMPILE_SIGNING_MODE'] = 'automatic'
        for path in self.directory.glob('*.plist'):
            path.unlink()
        options = self.export_options()
        self.assertEqual(options['signingStyle'], 'automatic')
        self.assertNotIn('provisioningProfiles', options)

    def test_search_profile_is_masked_by_the_native_release_entry_point(self):
        spec = importlib.util.spec_from_file_location('search_signing_native', ROOT / '.agents/ci/native.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertIn('IOS_PROFILE_SAFARI_BASE64', module.NAMES)
        self.assertIn('IOS_PROFILE_SHARE_BASE64', module.NAMES)
        example = json.loads((ROOT / '.agents/ci/tailscale.example.json').read_text())
        self.assertEqual(example['setec_access']['principal'], example['tag'])
        self.assertCountEqual(example['setec_access']['secrets'],
                              ['devices/doompile-ci/' + name for name in module.NAMES])
