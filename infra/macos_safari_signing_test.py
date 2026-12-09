"""Validate the App Group authorization required by the exported Safari extension."""
from datetime import datetime, timedelta
import contextlib
import importlib.util
import io
from pathlib import Path
import plistlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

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
                             'com.apple.security.application-groups': ['TESTTEAM.group.app.doompile']},
        }

    def test_exact_developer_id_app_and_extension_groups_are_authorized(self):
        for bundle in ('app.doompile.macos', 'app.doompile.macos.safari'):
            signing.validate_profile(self.profile(bundle), bundle, 'TESTTEAM')
            wildcard = self.profile(bundle)
            wildcard['Entitlements']['com.apple.security.application-groups'] = ['TESTTEAM.*']
            signing.validate_profile(wildcard, bundle, 'TESTTEAM')

    def test_missing_group_wrong_bundle_team_and_expired_profiles_are_rejected(self):
        changes = [
            {'TeamIdentifier': ['OTHERTEAM']},
            {'ProvisionsAllDevices': False},
            {'ExpirationDate': datetime.now() - timedelta(seconds=1)},
            {'Entitlements': {'com.apple.application-identifier': 'TESTTEAM.app.other',
                              'com.apple.security.application-groups': ['TESTTEAM.group.app.doompile']}},
            {'Entitlements': {'com.apple.application-identifier': 'TESTTEAM.app.doompile.macos.safari',
                              'com.apple.security.application-groups': ['group.somewhere.else']}},
            {'Entitlements': {'com.apple.application-identifier': 'TESTTEAM.app.doompile.macos.safari',
                              'com.apple.security.application-groups': ['group.app.doompile']}},
            {'Entitlements': {'com.apple.application-identifier': 'TESTTEAM.app.doompile.macos.safari',
                              'com.apple.security.application-groups': ['OTHERTEAM.*']}},
        ]
        for change in changes:
            with self.subTest(change=change), self.assertRaises(ValueError):
                signing.validate_profile({**self.profile(), **change}, 'app.doompile.macos.safari', 'TESTTEAM')

    def test_associated_domains_need_an_exact_or_wildcard_profile_grant(self):
        profile = self.profile('app.doompile.macos')
        domains = ['applinks:example.com']
        with self.assertRaisesRegex(ValueError, 'associated domains'):
            signing.validate_profile(profile, 'app.doompile.macos', 'TESTTEAM', domains)
        for grant in (domains, ['*'], '*'):
            profile['Entitlements']['com.apple.developer.associated-domains'] = grant
            signing.validate_profile(profile, 'app.doompile.macos', 'TESTTEAM', domains)

    def test_export_requires_matching_info_and_signed_group_without_requiring_a_legacy_profile(self):
        group = 'TESTTEAM.group.app.doompile'
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory) / 'Doompile.app'
            extension = app / 'Contents/PlugIns/DoompileGigaSearch.appex'
            for path, bundle in ((app, 'app.doompile.macos'), (extension, 'app.doompile.macos.safari')):
                (path / 'Contents').mkdir(parents=True, exist_ok=True)
                (path / 'Contents/Info.plist').write_bytes(plistlib.dumps({
                    'CFBundleIdentifier': bundle, 'CFBundleVersion': '1',
                    'CFBundleShortVersionString': '1', 'CFBundleExecutable': 'Doompile',
                    'DoompileAppGroup': group,
                }))
            (extension / 'Contents/Resources').mkdir()
            (extension / 'Contents/Resources/manifest.json').write_text('{}')
            signed_group = group
            signed_domains = []

            def command(*args):
                if '--verbose=4' in args:
                    return subprocess.CompletedProcess(args, 0, b'', b'Authority=Developer ID Application: Example\nTeamIdentifier=TESTTEAM\nflags=0x10000(runtime)\n')
                if '--entitlements' in args:
                    values = {'com.apple.security.application-groups': [signed_group]}
                    if args[-1] == str(extension):
                        values['com.apple.security.app-sandbox'] = True
                    elif signed_domains:
                        values['com.apple.developer.associated-domains'] = signed_domains
                    return subprocess.CompletedProcess(args, 0, plistlib.dumps(values), b'')
                return subprocess.CompletedProcess(args, 0, b'', b'')

            with patch.object(signing, 'command', command), contextlib.redirect_stdout(io.StringIO()):
                signing.verify(app, 'TESTTEAM')
                signed_domains = ['applinks:example.com']
                with self.assertRaisesRegex(ValueError, 'Associated Domains require'):
                    signing.verify(app, 'TESTTEAM')
                signed_domains = []
                signed_group = 'group.app.doompile'
                with self.assertRaisesRegex(ValueError, 'entitlement must match'):
                    signing.verify(app, 'TESTTEAM')
                signed_group = group
                info_path = extension / 'Contents/Info.plist'
                info = plistlib.loads(info_path.read_bytes())
                info['DoompileAppGroup'] = '$(DOOMPILE_SEARCH_APP_GROUP)'
                info_path.write_bytes(plistlib.dumps(info))
                with self.assertRaisesRegex(ValueError, 'setting must match'):
                    signing.verify(app, 'TESTTEAM')


if __name__ == '__main__':
    unittest.main()
