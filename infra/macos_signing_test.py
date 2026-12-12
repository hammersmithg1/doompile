"""Validate Developer ID signing and profile selection for the Mac app."""
from datetime import datetime, timedelta
import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import plistlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('macos_signing', ROOT / 'apps/macos/scripts/verify-signing.py')
signing = importlib.util.module_from_spec(spec)
spec.loader.exec_module(signing)
preparation_spec = importlib.util.spec_from_file_location('macos_signing_preparation', ROOT / 'apps/macos/scripts/prepare-signing.py')
preparation = importlib.util.module_from_spec(preparation_spec)
preparation_spec.loader.exec_module(preparation)


class MacSigningTests(unittest.TestCase):
    def profile(self, bundle='app.doompile.macos'):
        return {
            'TeamIdentifier': ['TESTTEAM'], 'ProvisionsAllDevices': True,
            'ApplicationIdentifierPrefix': ['TESTTEAM'],
            'ExpirationDate': datetime.now() + timedelta(days=1),
            'Entitlements': {'com.apple.application-identifier': 'TESTTEAM.' + bundle,
                             'com.apple.developer.team-identifier': 'TESTTEAM'},
        }

    def test_developer_id_host_profile_accepts_current_and_legacy_prefixes(self):
        signing.validate_profile(self.profile(), 'app.doompile.macos', 'TESTTEAM')
        legacy = self.profile()
        legacy['ApplicationIdentifierPrefix'] = ['OLDPREFIX']
        legacy['Entitlements']['com.apple.application-identifier'] = 'OLDPREFIX.app.doompile.macos'
        signing.validate_profile(legacy, 'app.doompile.macos', 'TESTTEAM')

    def test_wrong_bundle_team_and_expired_profiles_are_rejected(self):
        changes = [
            {'TeamIdentifier': ['OTHERTEAM']},
            {'ApplicationIdentifierPrefix': ['OTHERPREFIX']},
            {'ProvisionsAllDevices': False},
            {'ExpirationDate': datetime.now() - timedelta(seconds=1)},
            {'Entitlements': {'com.apple.application-identifier': 'TESTTEAM.app.other',
                              'com.apple.developer.team-identifier': 'TESTTEAM'}},
            {'Entitlements': {'com.apple.application-identifier': 'TESTTEAM.app.doompile.macos',
                              'com.apple.developer.team-identifier': 'OTHERTEAM'}},
            {'Entitlements': {'com.apple.application-identifier': 'TESTTEAM.app.doompile.macos',
                              'com.apple.developer.team-identifier': 'TESTTEAM',
                              'get-task-allow': True}},
        ]
        for change in changes:
            with self.subTest(change=change), self.assertRaises(ValueError):
                signing.validate_profile({**self.profile(), **change}, 'app.doompile.macos', 'TESTTEAM')

    def test_associated_domains_need_an_exact_or_wildcard_profile_grant(self):
        profile = self.profile('app.doompile.macos')
        domains = ['applinks:example.com']
        with self.assertRaisesRegex(ValueError, 'associated domains'):
            signing.validate_profile(profile, 'app.doompile.macos', 'TESTTEAM', domains)
        for grant in (domains, ['*'], '*'):
            profile['Entitlements']['com.apple.developer.associated-domains'] = grant
            signing.validate_profile(profile, 'app.doompile.macos', 'TESTTEAM', domains)

    def candidate(self, certificate=b'local-certificate'):
        profile = self.profile('app.doompile.macos')
        profile.update(UUID='12345678-ABCD-1234-ABCD-123456789ABC', DeveloperCertificates=[certificate])
        profile['Entitlements']['com.apple.developer.associated-domains'] = '*'
        return ({'attributes': {'profileType': 'MAC_APP_DIRECT', 'profileState': 'ACTIVE'}}, profile, b'signed-profile')

    def test_manual_export_selects_only_current_profiles_for_the_imported_certificate(self):
        valid = self.candidate()
        other_certificate = self.candidate(b'other-certificate')
        expired = self.candidate()
        expired[1]['ExpirationDate'] = datetime.now() - timedelta(seconds=1)
        other_domains = self.candidate()
        other_domains[1]['Entitlements']['com.apple.developer.associated-domains'] = ['applinks:other.example']
        inactive = self.candidate()
        inactive[0]['attributes']['profileState'] = 'INVALID'
        candidates = [other_certificate, expired, other_domains, inactive]
        with self.assertRaisesRegex(ValueError, 'No valid local Developer ID profile'):
            preparation.choose_profile(candidates, 'app.doompile.macos', 'TESTTEAM', b'local-certificate', ['applinks:example.com'])
        chosen = preparation.choose_profile([*candidates, valid], 'app.doompile.macos', 'TESTTEAM', b'local-certificate', ['applinks:example.com'])
        self.assertEqual(chosen, valid)

    def test_export_must_use_the_selected_leaf_certificate_and_profile(self):
        _, profile, _ = self.candidate()
        certificate = b'local-certificate'
        options = {'signingCertificate': hashlib.sha1(certificate).hexdigest(),
                   'provisioningProfiles': {'app.doompile.macos': profile['UUID']}}
        signing.validate_export_selection(certificate, profile, 'app.doompile.macos', options)
        for change in ({'UUID': 'another-profile'}, {'DeveloperCertificates': [b'another-certificate']}):
            with self.assertRaises(ValueError):
                signing.validate_export_selection(certificate, {**profile, **change}, 'app.doompile.macos', options)
        with self.assertRaises(ValueError):
            signing.validate_export_selection(b'another-certificate', profile, 'app.doompile.macos', options)

    def test_extract_certificate_uses_attached_optional_argument(self):
        certificate = b'signed-leaf-certificate'

        def codesign(*arguments):
            self.assertEqual(arguments[:2], ('codesign', '--display'))
            # codesign's optional long-option argument is consumed only after
            # '='; a separate prefix would be treated as another input file.
            option = next((arg for arg in arguments if arg.startswith('--extract-certificates=')), None)
            if option is None:
                raise ValueError('The prefix was parsed as another code path')
            self.assertEqual(len(arguments), 4)
            Path(option.split('=', 1)[1] + '0').write_bytes(certificate)
            return subprocess.CompletedProcess(arguments, 0, b'', b'')

        with patch.object(signing, 'command', codesign):
            self.assertEqual(signing.extract_leaf_certificate(Path('/example.app')), certificate)

    def test_codesign_failure_reports_operation_and_stderr(self):
        failed = subprocess.CompletedProcess([], 1, b'', b'code object is not signed at all')
        with patch.object(signing.subprocess, 'run', return_value=failed):
            with self.assertRaisesRegex(ValueError, 'codesign --verify --deep\\ncode object is not signed at all'):
                signing.command('codesign', '--verify', '--deep', '--strict', '/example.app')

    def test_cleanup_removes_only_profiles_installed_by_this_release(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            profiles = root / 'profiles'
            profiles.mkdir()
            owned = profiles / '12345678-ABCD-1234-ABCD-123456789ABC.provisionprofile'
            existing = profiles / 'existing.provisionprofile'
            owned.write_bytes(b'owned')
            existing.write_bytes(b'existing')
            (root / 'installed-profiles.json').write_text(json.dumps([str(owned)]))
            with patch.object(preparation, 'profiles_directory', return_value=profiles):
                preparation.cleanup(root)
            self.assertFalse(owned.exists())
            self.assertEqual(existing.read_bytes(), b'existing')
    def test_export_preserves_host_identity_domains_and_unsandboxed_storage(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory) / 'Doompile.app'
            (app / 'Contents').mkdir(parents=True)
            (app / 'Contents/Info.plist').write_bytes(plistlib.dumps({
                'CFBundleIdentifier': 'app.doompile.macos', 'CFBundleVersion': '1',
                'CFBundleShortVersionString': '1', 'CFBundleExecutable': 'Doompile',
            }))
            signed_domains = []
            sandboxed = False

            def command(*args):
                if '--verbose=4' in args:
                    return subprocess.CompletedProcess(args, 0, b'', b'Authority=Developer ID Application: Example\nTeamIdentifier=TESTTEAM\nflags=0x10000(runtime)\n')
                if '--entitlements' in args:
                    values = {}
                    if signed_domains:
                        values['com.apple.developer.associated-domains'] = signed_domains
                    if sandboxed:
                        values['com.apple.security.app-sandbox'] = True
                    return subprocess.CompletedProcess(args, 0, plistlib.dumps(values), b'')
                return subprocess.CompletedProcess(args, 0, b'', b'')

            with patch.object(signing, 'command', command), contextlib.redirect_stdout(io.StringIO()):
                signing.verify(app, 'TESTTEAM')
                with self.assertRaisesRegex(ValueError, 'Associated Domains changed'):
                    signing.verify(app, 'TESTTEAM', expected_domains=['applinks:example.com'])
                signed_domains = ['applinks:example.com']
                with self.assertRaisesRegex(ValueError, 'Associated Domains require'):
                    signing.verify(app, 'TESTTEAM')
                signed_domains = []
                sandboxed = True
                with self.assertRaisesRegex(ValueError, 'relocate its existing data'):
                    signing.verify(app, 'TESTTEAM')
                sandboxed = False
                (app / 'Contents/PlugIns/Legacy.appex').mkdir(parents=True)
                with self.assertRaisesRegex(ValueError, 'must not contain browser extensions'):
                    signing.verify(app, 'TESTTEAM')


if __name__ == '__main__':
    unittest.main()
