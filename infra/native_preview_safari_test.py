"""Exercise bounded public Safari setup and independent fallback evidence."""
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('preview_safari', ROOT / '.agents/ci/preview_safari.py')
safari = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(safari)
PNG = b'\x89PNG\r\n\x1a\nfixture'


class PreviewSafariTests(unittest.TestCase):
    def test_prewarm_requires_verified_installed_app_before_any_cli(self):
        for installation in (None, {}, [], {'verified': False}):
            with self.subTest(installation=installation), tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                if installation is not None:
                    (output / 'safari-installation.json').write_text(json.dumps(installation))
                with patch.object(safari.subprocess, 'run') as command:
                    self.assertEqual(safari.prewarm('device', output), 1)
                command.assert_not_called()
                self.assertEqual(json.loads((output / 'safari-prewarm.json').read_text())['reason'],
                                 'installation_not_verified')

    def test_public_launch_and_screenshot_share_the_sixty_second_budget(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            (output / 'safari-installation.json').write_text('{"verified": true}')
            calls, clock = [], [100.0]
            def run(args, *, capture_output, timeout):
                self.assertTrue(capture_output)
                calls.append((args, timeout))
                if args[2] == 'launch':
                    clock[0] += 49
                    return subprocess.CompletedProcess(args, 0, b'com.apple.mobilesafari: 123\n', b'')
                self.assertLessEqual(timeout, 10)
                clock[0] += 9
                Path(args[-1]).write_bytes(PNG)
                return subprocess.CompletedProcess(args, 0, b'', b'')
            with patch.object(safari.subprocess, 'run', side_effect=run), \
                    patch.object(safari.time, 'monotonic', side_effect=lambda: clock[0]):
                self.assertEqual(safari.prewarm('device', output), 0)
            self.assertEqual(calls[0], (['xcrun', 'simctl', 'launch', 'device', 'com.apple.mobilesafari'], 50))
            self.assertEqual(calls[1][0], ['xcrun', 'simctl', 'io', 'device', 'screenshot', str(output / 'safari-prewarm.png')])
            self.assertLessEqual(clock[0] - 100, 60)
            metadata = json.loads((output / 'safari-prewarm.json').read_text())
            self.assertEqual(metadata['processID'], 123)
            self.assertEqual(metadata['readiness'], 'public_cli_process_only')
            self.assertEqual(metadata['screenshot']['sha256'], hashlib.sha256(PNG).hexdigest())
            self.assertFalse((output / 'captures').exists())

    def test_launch_failures_preserve_allowlisted_metadata_without_raw_stderr(self):
        cases = [(70, b'', False, 'launch_failed'), (0, b'no PID\n', False, 'pid_not_reported'),
                 (0, b'com.apple.mobilesafari: 123\ncom.apple.mobilesafari: 456\n', False, 'pid_not_reported'),
                 (None, b'', True, 'launch_timeout')]
        for code, stdout, timed_out, reason in cases:
            with self.subTest(reason=reason, stdout=stdout), tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                (output / 'safari-installation.json').write_text('{"verified": true}')
                def run(args, *, capture_output, timeout):
                    if args[2] == 'launch':
                        if timed_out:
                            raise subprocess.TimeoutExpired(args, timeout)
                        return subprocess.CompletedProcess(args, code, stdout,
                            b'Error (domain=FBSOpenApplicationServiceErrorDomain, code=3): https://private.invalid/?key=sentinel-secret')
                    Path(args[-1]).write_bytes(PNG)
                    return subprocess.CompletedProcess(args, 0, b'', b'')
                with patch.object(safari.subprocess, 'run', side_effect=run):
                    self.assertEqual(safari.prewarm('device', output), 1)
                text = (output / 'safari-prewarm.json').read_text()
                metadata = json.loads(text)
                self.assertFalse(metadata['ready'])
                self.assertEqual(metadata['reason'], reason)
                self.assertTrue(metadata['screenshot']['pngPresent'])
                if not timed_out:
                    self.assertEqual(metadata['errorDomain'], 'FBSOpenApplicationServiceErrorDomain')
                    self.assertEqual(metadata['errorCode'], 3)
                self.assertNotIn('private.invalid', text)
                self.assertNotIn('sentinel-secret', text)
                self.assertNotIn('stderr', metadata)

    def test_failure_logs_are_filtered_redacted_bounded_and_independent_of_xcresult(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            calls = []
            sensitive = ('2026-12-06 MobileSafari launch https://giga.chat/?prompt=sentinel-url\n'
                         'MobileSafari opening doompile://callback?code=sentinel-custom\n'
                         'MobileSafari opening file:///private/sentinel-file\n'
                         'MobileSafari opening doompile:callback?code=sentinel-opaque\n'
                         'MobileSafari Bearer sentinel-standalone\n'
                         'Authorization: Bearer sentinel-bearer\n'
                         'Cookie: session=sentinel-cookie; another=sentinel-other\n')
            data = (sensitive * 4000).encode()
            def run(args, *, capture_output, timeout):
                calls.append(args)
                self.assertLessEqual(timeout, 30)
                if args[2] == 'io':
                    return subprocess.CompletedProcess(args, 1, b'', b'no screen')
                self.assertEqual(args[:9], ['xcrun', 'simctl', 'spawn', 'device', 'log', 'show', '--last', '15m', '--style'])
                self.assertIn('process == "SpringBoard"', args[-1])
                self.assertIn('process == "runningboardd"', args[-1])
                self.assertIn('com.apple.mobilesafari', args[-1])
                return subprocess.CompletedProcess(args, 0, data, b'')
            with patch.object(safari.subprocess, 'run', side_effect=run):
                self.assertEqual(safari.failure_evidence('device', output), 0)
            self.assertEqual(len(calls), 2)
            self.assertFalse((output / 'Preview.xcresult').exists())
            self.assertFalse((output / 'captures').exists())
            log = (output / 'safari-launch.log').read_bytes()
            self.assertLessEqual(len(log), safari.LOG_LIMIT)
            for private in (b'sentinel-url', b'sentinel-custom', b'sentinel-file', b'sentinel-opaque',
                            b'sentinel-standalone', b'sentinel-bearer', b'sentinel-cookie', b'sentinel-other',
                            b'https://', b'doompile:', b'file:'):
                self.assertNotIn(private, log)
            metadata = json.loads((output / 'safari-failure.json').read_text())
            self.assertFalse(metadata['screenshot']['pngPresent'])
            self.assertTrue(metadata['log']['truncated'])
            self.assertEqual(metadata['log']['sha256'], hashlib.sha256(log).hexdigest())


if __name__ == '__main__':
    unittest.main()
