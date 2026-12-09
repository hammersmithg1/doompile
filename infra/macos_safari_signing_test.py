"""Validate the App Group authorization required by the exported Safari extension."""
from datetime import datetime, timedelta
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('macos_safari_signing', ROOT / 'apps/macos/scripts/verify-safari-signing.py')
signing = importlib.util.module_from_spec(spec)
spec.loader.exec_module(signing)


class MacSafariSigningTests(unittest.TestCase):
    def profile(self, bundle='app.doompile.macos.safari'):
        return {
            'TeamIdentifier': ['TESTTEAM'], 'ProvisionsAllDevices': True,
            'ExpirationDate': datetime.now() + timedelta(days=1),
            'Entitlements': {'com.apple.application-identifier': 'TESTTEAM.' + bundle,
                             'com.apple.security.application-groups': ['group.app.doompile']},
        }

    def test_exact_developer_id_app_and_extension_groups_are_authorized(self):
        for bundle in ('app.doompile.macos', 'app.doompile.macos.safari'):
            signing.validate_profile(self.profile(bundle), bundle, 'TESTTEAM')

    def test_missing_group_wrong_bundle_team_and_expired_profiles_are_rejected(self):
        changes = [
            {'TeamIdentifier': ['OTHERTEAM']},
            {'ProvisionsAllDevices': False},
            {'ExpirationDate': datetime.now() - timedelta(seconds=1)},
            {'Entitlements': {'com.apple.application-identifier': 'TESTTEAM.app.other',
                              'com.apple.security.application-groups': ['group.app.doompile']}},
            {'Entitlements': {'com.apple.application-identifier': 'TESTTEAM.app.doompile.macos.safari',
                              'com.apple.security.application-groups': ['group.somewhere.else']}},
        ]
        for change in changes:
            with self.subTest(change=change), self.assertRaises(ValueError):
                signing.validate_profile({**self.profile(), **change}, 'app.doompile.macos.safari', 'TESTTEAM')


if __name__ == '__main__':
    unittest.main()
