import importlib.util
import json
from pathlib import Path
import unittest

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


native_spec = importlib.util.spec_from_file_location('native_release', Path(__file__).resolve().parents[1]/'.agents/ci/native.py')
native = importlib.util.module_from_spec(native_spec)
native_spec.loader.exec_module(native)


class TestFlightAvailabilityTests(unittest.TestCase):
    def api(self, state='VALID', beta='IN_BETA_TESTING'):
        from types import SimpleNamespace
        from unittest.mock import Mock
        return SimpleNamespace(
            access_token=Mock(),
            builds=Mock(return_value={'data': [{'id': 'expected-build', 'attributes': {'version': '42.1', 'processingState': state}}]}),
            request=Mock(return_value={'data': {'attributes': {'internalBuildState': beta}}}),
        )

    def wait(self, api, *, timeout=60):
        import contextlib
        import io
        self.elapsed = 0
        def sleep(seconds):
            self.elapsed += seconds
        with contextlib.redirect_stdout(io.StringIO()):
            return native.wait_for_testflight(api, '42.1', timeout=timeout, poll_interval=20, now=lambda: self.elapsed, sleep=sleep)

    def test_manual_upload_waits_until_exact_build_is_in_beta_testing(self):
        import os
        from unittest.mock import patch
        api = self.api()
        api.builds.return_value['data'].insert(0, {'id': 'other-build', 'attributes': {'version': '43.1', 'processingState': 'VALID'}})
        api.request.side_effect = [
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
        self.assertEqual(api.request.call_count, 2)
        self.assertTrue(all(call.args == ('/v1/builds/expected-build/buildBetaDetail',) for call in api.request.call_args_list))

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
        api.request.assert_not_called()
