import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

UPLOAD_UUID = '11111111-1111-4111-8111-111111111111'
OLD_UPLOAD_UUID = '22222222-2222-4222-8222-222222222222'
VERSION = '2.0.0'
COMMIT = 'a' * 40


def manifest_bytes(**changes):
    return json.dumps({'platform': 'ios', 'file': 'Doompile-iOS-42.1.ipa', 'commit': COMMIT,
                       'version': VERSION, 'build': '42.1', **changes}).encode()

spec = importlib.util.spec_from_file_location('upload_ios', Path(__file__).resolve().parents[1]/'.agents/ci/upload_ios.py')
upload = importlib.util.module_from_spec(spec)
spec.loader.exec_module(upload)


class IOSUploadTests(unittest.TestCase):
    def test_accepts_only_positive_receipt(self):
        receipt = {'success-message': "No errors uploading 'Doompile.ipa'"}
        self.assertEqual(upload.require_upload_success(0, json.dumps(receipt)), receipt)

    def test_zero_exit_does_not_hide_apple_validation_error(self):
        receipt = {'product-errors': [{'code': 409, 'message': 'Invalid manifest file'}]}
        with self.assertRaisesRegex(RuntimeError, 'rejected'):
            upload.require_upload_success(0, json.dumps(receipt))

    def test_rejects_unconfirmed_or_failed_upload(self):
        for status, output in [(0, '{}'), (0, 'UPLOAD FAILED with 1 error'), (0, '[]'),
                               (1, '{"success-message":"stale receipt"}')]:
            with self.subTest(status=status, output=output), self.assertRaises(RuntimeError):
                upload.require_upload_success(status, output)

    def test_positive_upload_preserves_actual_uuid_and_source_without_stale_proof(self):
        from types import SimpleNamespace
        import contextlib
        import io
        import os
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / 'Doompile-iOS-42.1.ipa'
            archive.write_bytes(b'test-only archive')
            manifest = manifest_bytes()
            archive.with_name('release.json').write_bytes(manifest)
            sidecar = archive.with_name('TestFlight-upload.json')
            sidecar.write_text('old positive proof')
            def run(*args, **kwargs):
                self.assertFalse(sidecar.exists(), 'Stale identity must be removed before calling Apple')
                return SimpleNamespace(returncode=0, stderr='', stdout=json.dumps({
                    'success-message': 'Uploaded', 'details': {'delivery-uuid': UPLOAD_UUID}}))
            with patch.object(upload.subprocess, 'run', side_effect=run), \
                    patch.object(upload.sys, 'argv', ['upload_ios.py', str(archive)]), \
                    patch.dict(os.environ, {'APP_STORE_CONNECT_KEY_ID': 'test-key', 'APP_STORE_CONNECT_ISSUER_ID': 'test-issuer'}), \
                    contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                upload.main()
            receipt = json.loads(sidecar.read_text())
            self.assertEqual(receipt['deliveryUUID'], UPLOAD_UUID)
            self.assertEqual(native.validated_upload_uuid(receipt, manifest, '42.1', COMMIT), UPLOAD_UUID)
            self.assertEqual(sidecar.stat().st_mode & 0o777, 0o600)
            self.assertFalse(archive.with_name('TestFlight-availability.json').exists())

    def test_failed_or_malformed_upload_removes_old_uuid_and_writes_no_positive_sidecar(self):
        from types import SimpleNamespace
        import contextlib
        import io
        import os
        for payload in [{'product-errors': [{'code': 409}]},
                        {'success-message': 'Uploaded'},
                        {'success-message': 'Uploaded', 'details': []},
                        {'success-message': 'Uploaded', 'details': {'delivery-uuid': 'not-a-uuid'}},
                        {'success-message': 'Uploaded', 'details': {'delivery-uuid': '0' * 8 + '-0000-0000-0000-' + '0' * 12}}]:
            with self.subTest(payload=payload), tempfile.TemporaryDirectory() as directory:
                archive = Path(directory) / 'Doompile-iOS-42.1.ipa'
                archive.with_name('release.json').write_bytes(manifest_bytes())
                sidecar = archive.with_name('TestFlight-upload.json')
                sidecar.write_text('old proof')
                with patch.object(upload.subprocess, 'run', return_value=SimpleNamespace(
                        returncode=0, stdout=json.dumps(payload), stderr='')), \
                        patch.object(upload.sys, 'argv', ['upload_ios.py', str(archive)]), \
                        patch.dict(os.environ, {'APP_STORE_CONNECT_KEY_ID': 'test-key', 'APP_STORE_CONNECT_ISSUER_ID': 'test-issuer'}), \
                        contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                    with self.assertRaises(RuntimeError):
                        upload.main()
                self.assertFalse(sidecar.exists())

    def test_poll_rejects_stale_foreign_or_malformed_sidecar(self):
        source = manifest_bytes()
        receipt = upload.upload_receipt({'details': {'delivery-uuid': UPLOAD_UUID}}, source, 'Doompile-iOS-42.1.ipa')
        for change in [{'deliveryUUID': '../other'}, {'deliveryUUID': '00000000-0000-0000-0000-000000000000'},
                       {'schema': True}, {'commit': 'b' * 40}, {'buildNumber': '41.1'},
                       {'version': '1.0.0'}, {'manifestSHA256': 'f' * 64}]:
            with self.subTest(change=change), self.assertRaisesRegex(SystemExit, 'stale or invalid'):
                native.validated_upload_uuid({**receipt, **change}, source, '42.1', COMMIT)
        with self.assertRaisesRegex(SystemExit, 'stale or invalid'):
            native.validated_upload_uuid(receipt, manifest_bytes(file='different.ipa'), '42.1', COMMIT)


native_spec = importlib.util.spec_from_file_location('native_release', Path(__file__).resolve().parents[1]/'.agents/ci/native.py')
native = importlib.util.module_from_spec(native_spec)
native_spec.loader.exec_module(native)


class TestFlightAvailabilityTests(unittest.TestCase):
    def api(self, state='VALID', beta='IN_BETA_TESTING', upload_state='COMPLETE'):
        from types import SimpleNamespace
        api = SimpleNamespace(
            access_token=Mock(),
            builds=Mock(return_value={'data': [{'id': 'expected-build', 'attributes': {'version': '42.1', 'processingState': state}}]}),
            upload=Mock(return_value={'data': {'type': 'buildUploads', 'id': UPLOAD_UUID,
                'attributes': {'cfBundleVersion': '42.1', 'cfBundleShortVersionString': VERSION, 'platform': 'IOS',
                               'state': {'state': upload_state, 'errors': []}},
                'relationships': {'build': {'data': {'type': 'builds', 'id': 'expected-build'}}}}}),
            beta=Mock(return_value={'data': {'attributes': {'internalBuildState': beta}}}),
        )
        def request(path):
            if path == '/v1/buildUploads/'+UPLOAD_UUID+'?include=build':
                return api.upload()
            if path == '/v1/builds/expected-build/buildBetaDetail':
                return api.beta()
            self.fail('Unexpected App Store Connect request: '+path)
        api.request = Mock(side_effect=request)
        return api

    def wait(self, api, *, timeout=60):
        import contextlib
        import io
        self.elapsed = 0
        def sleep(seconds):
            self.elapsed += seconds
        with contextlib.redirect_stdout(io.StringIO()):
            return native.wait_for_testflight(api, '42.1', UPLOAD_UUID, VERSION,
                timeout=timeout, poll_interval=20, now=lambda: self.elapsed, sleep=sleep)

    def test_manual_upload_waits_until_exact_build_is_in_beta_testing(self):
        import os
        from unittest.mock import patch
        api = self.api()
        api.builds.return_value['data'].insert(0, {'id': 'other-build', 'attributes': {'version': '43.1', 'processingState': 'VALID'}})
        api.beta.side_effect = [
            {'data': {'attributes': {'internalBuildState': 'READY_FOR_BETA_TESTING'}}},
            {'data': {'attributes': {'internalBuildState': 'IN_BETA_TESTING'}}},
        ]
        with patch.dict(os.environ, {'GITHUB_EVENT_NAME': 'workflow_dispatch'}):
            receipt = self.wait(api)
        self.assertEqual(self.elapsed, 20)
        self.assertEqual(receipt['buildId'], 'expected-build')
        self.assertEqual(receipt['buildNumber'], '42.1')
        self.assertEqual(receipt['processingState'], 'VALID')
        self.assertEqual(receipt['internalBuildState'], 'IN_BETA_TESTING')
        self.assertTrue(receipt['verifiedAt'])
        self.assertEqual(receipt['deliveryUUID'], UPLOAD_UUID)
        self.assertEqual(api.beta.call_count, 2)
        self.assertEqual(api.upload.call_count, 2)

    def test_processing_success_alone_never_produces_availability_receipt(self):
        api = self.api(beta='READY_FOR_BETA_TESTING')
        with self.assertRaisesRegex(SystemExit, 'Timed out'):
            self.wait(api, timeout=40)
        self.assertEqual(self.elapsed, 40)

    def test_unavailable_distribution_states_fail_instead_of_reporting_success(self):
        for beta in ['MISSING_EXPORT_COMPLIANCE', 'PROCESSING_EXCEPTION', 'EXPIRED']:
            with self.subTest(beta=beta), self.assertRaisesRegex(SystemExit, 'cannot distribute'):
                self.wait(self.api(beta=beta))

    def test_invalid_apple_processing_fails_before_checking_distribution(self):
        api = self.api(state='INVALID')
        with self.assertRaisesRegex(SystemExit, 'Apple rejected'):
            self.wait(api)
        api.beta.assert_not_called()

    def test_failed_upload_not_listed_as_build_fails_immediately_with_safe_error_codes(self):
        api = self.api(upload_state='FAILED')
        api.upload.return_value['data']['attributes']['state'].update(
            errors=[{'code': '90626', 'description': '/private/path?token=do-not-print'},
                    {'code': 'DO_NOT_PRINT_SECRET', 'description': 'private metadata'}],
            warnings=[{'code': '90725', 'description': 'Future SDK warning'}])
        api.builds.return_value = {'data': []}
        with self.assertRaisesRegex(SystemExit, 'codes: 90626') as caught:
            self.wait(api)
        self.assertEqual(self.elapsed, 0)
        self.assertNotIn('do-not-print', str(caught.exception))
        self.assertNotIn('DO_NOT_PRINT_SECRET', str(caught.exception))
        self.assertNotIn('90725', str(caught.exception))
        api.builds.assert_not_called()
        api.beta.assert_not_called()

    def test_same_number_from_a_different_upload_uuid_cannot_reject_or_confirm_this_upload(self):
        api = self.api(upload_state='FAILED')
        api.upload.return_value['data']['id'] = OLD_UPLOAD_UUID
        with self.assertRaisesRegex(SystemExit, 'different or malformed upload'):
            self.wait(api)
        api.builds.assert_not_called()

    def test_upload_identity_version_and_platform_must_match(self):
        for field, value in [('cfBundleVersion', '41.1'), ('cfBundleShortVersionString', '1.0.0'), ('platform', 'MAC_OS')]:
            api = self.api()
            api.upload.return_value['data']['attributes'][field] = value
            with self.subTest(field=field), self.assertRaisesRegex(SystemExit, 'different or malformed upload'):
                self.wait(api)
            api.builds.assert_not_called()

    def test_upload_complete_alone_does_not_confirm_testflight_availability(self):
        api = self.api()
        api.builds.return_value = {'data': []}
        with self.assertRaisesRegex(SystemExit, 'Timed out'):
            self.wait(api, timeout=40)
        self.assertEqual(self.elapsed, 40)
        api.beta.assert_not_called()

    def test_processing_new_upload_does_not_accept_old_available_build_with_same_number(self):
        api = self.api(upload_state='PROCESSING')
        with self.assertRaisesRegex(SystemExit, 'Timed out'):
            self.wait(api, timeout=40)
        api.builds.assert_not_called()
        api.beta.assert_not_called()

    def test_complete_upload_uses_its_linked_build_not_an_old_build_number_match(self):
        api = self.api()
        api.upload.return_value['data']['relationships']['build']['data']['id'] = 'new-build-not-yet-listed'
        with self.assertRaisesRegex(SystemExit, 'Timed out'):
            self.wait(api, timeout=40)
        api.beta.assert_not_called()

    def test_eventually_consistent_exact_upload_404_waits_then_checks_actual_availability(self):
        api = self.api()
        api.upload.side_effect = [RuntimeError('App Store Connect HTTP 404 NOT_FOUND'), api.upload.return_value]
        receipt = self.wait(api)
        self.assertEqual(self.elapsed, 20)
        self.assertEqual(receipt['deliveryUUID'], UPLOAD_UUID)
        self.assertEqual(receipt['internalBuildState'], 'IN_BETA_TESTING')

    def test_other_upload_api_errors_are_not_hidden_as_processing(self):
        api = self.api()
        api.upload.side_effect = RuntimeError('App Store Connect HTTP 401 NOT_AUTHORIZED')
        with self.assertRaisesRegex(RuntimeError, '401'):
            self.wait(api)
        self.assertEqual(self.elapsed, 0)
        api.builds.assert_not_called()
