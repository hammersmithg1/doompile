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
SIMULATOR = '223DB115-59BF-4011-ACAD-0746BCE1D557'
NONCE = 'a' * 32
REQUEST = 'F8820094-C71E-40B6-B860-1C70F9CC0471'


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
                if args[2] == 'ui':
                    return subprocess.CompletedProcess(args, 0, b'light\n' if len(args) == 5 else b'', b'')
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
            self.assertEqual(calls[0][0], ['xcrun', 'simctl', 'ui', 'device', 'appearance'])
            self.assertEqual(calls[1][0], ['xcrun', 'simctl', 'ui', 'device', 'appearance', 'light'])
            self.assertEqual(calls[3], (['xcrun', 'simctl', 'launch', 'device', 'com.apple.mobilesafari'], 50))
            self.assertEqual(calls[4][0], ['xcrun', 'simctl', 'io', 'device', 'screenshot', str(output / 'safari-prewarm.png')])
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
                    if args[2] == 'ui':
                        return subprocess.CompletedProcess(args, 0, b'light\n' if len(args) == 5 else b'', b'')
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

    def appearance_session(self, output):
        safari.write_json(output, 'safari-prewarm.json', {
            'schema': 1, 'simulatorUDID': SIMULATOR, 'nonce': NONCE,
            'originalAppearance': 'dark', 'ready': True,
            'originalReadback': {'exitCode': 0, 'timedOut': False, 'appearance': 'dark'},
            'lightReadback': {'appearance': 'light'},
        })

    def test_dark_handshake_is_atomic_fixed_action_and_same_simulator(self):
        for mutation in ({}, {'nonce': 'b' * 32}, {'simulatorUDID': 'other'},
                         {'action': 'arbitrary-command'}, {'requestID': 'not-a-uuid'}, {'requestID': '-' * 36}):
            with self.subTest(mutation=mutation), tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                container = output / 'runner'
                container.mkdir()
                self.appearance_session(output)
                calls = []
                original_write = safari.write_json
                def write_json(path, name, value):
                    original_write(path, name, value)
                    if name.endswith('config.json'):
                        request = {**value, 'requestID': REQUEST, 'action': 'dark', **mutation}
                        original_write(path, safari.APPEARANCE_PREFIX + 'request.json', request)
                def run(args, *, capture_output, timeout):
                    calls.append(args)
                    self.assertLessEqual(timeout, 3)
                    if args[2] == 'get_app_container':
                        self.assertEqual(args[3:], [SIMULATOR, 'app.doompile.uitests.xctrunner', 'data'])
                        return subprocess.CompletedProcess(args, 0, str(container).encode(), b'')
                    self.assertEqual(args[:5], ['xcrun', 'simctl', 'ui', SIMULATOR, 'appearance'])
                    return subprocess.CompletedProcess(args, 0, b'dark\n' if len(args) == 5 else b'', b'')
                with patch.object(safari.subprocess, 'run', side_effect=run), \
                        patch.object(safari, 'write_json', side_effect=write_json), \
                        patch.object(safari.signal, 'signal'):
                    self.assertEqual(safari.coordinate(SIMULATOR, output), 1 if mutation else 0)
                ack = json.loads((container / 'Documents' / (safari.APPEARANCE_PREFIX + 'ack.json')).read_text())
                self.assertEqual(ack['status'], 'rejected' if mutation else 'applied')
                self.assertEqual(ack['nonce'], NONCE)
                self.assertEqual(ack['simulatorUDID'], SIMULATOR)
                self.assertEqual(ack['action'], 'dark')
                self.assertEqual(len(calls), 1 if mutation else 3)
                self.assertFalse(list(output.rglob('*.tmp')))

    def test_failed_cli_readback_cannot_acknowledge_dark(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            self.appearance_session(output)
            container = output / 'runner'
            container.mkdir()
            original_write = safari.write_json
            def write_json(path, name, value):
                original_write(path, name, value)
                if name.endswith('config.json'):
                    original_write(path, safari.APPEARANCE_PREFIX + 'request.json',
                                   {**value, 'requestID': REQUEST, 'action': 'dark'})
            def run(args, **_kwargs):
                data = str(container).encode() if args[2] == 'get_app_container' else b'light\n'
                return subprocess.CompletedProcess(args, 0, data, b'')
            with patch.object(safari.subprocess, 'run', side_effect=run), \
                    patch.object(safari, 'write_json', side_effect=write_json), patch.object(safari.signal, 'signal'):
                self.assertEqual(safari.coordinate(SIMULATOR, output), 1)
            self.assertEqual(json.loads((output / 'safari-appearance-coordinator.json').read_text())['status'], 'failed')

    def test_restore_uses_saved_original_after_failure_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            self.appearance_session(output)
            calls = []
            def run(args, *, capture_output, timeout):
                calls.append(args)
                self.assertLessEqual(timeout, 3)
                return subprocess.CompletedProcess(args, 0, b'dark\n' if len(args) == 5 else b'', b'')
            with patch.object(safari.subprocess, 'run', side_effect=run):
                self.assertEqual(safari.restore(SIMULATOR, output), 0)
                self.assertEqual(safari.restore(SIMULATOR, output), 0)
            self.assertEqual(len(calls), 2)
            self.assertEqual(calls[0][-1], 'dark')
            evidence = json.loads((output / 'safari-appearance-restore.json').read_text())
            self.assertEqual(evidence['status'], 'restored')
            self.assertEqual(evidence['nonce'], NONCE)
            # Missing/failed original readback never permits a theme mutation.
            (output / 'safari-prewarm.json').unlink()
            with patch.object(safari.subprocess, 'run') as command:
                self.assertEqual(safari.restore(SIMULATOR, output), 0)
                command.assert_not_called()

    def test_prewarm_unknown_original_never_changes_theme_or_launches(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            (output / 'safari-installation.json').write_text('{"verified": true}')
            with patch.object(safari.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, b'unknown', b'')) as command:
                self.assertEqual(safari.prewarm(SIMULATOR, output), 1)
            self.assertEqual(command.call_count, 1)
            self.assertEqual(json.loads((output / 'safari-prewarm.json').read_text())['reason'], 'original_appearance_unavailable')

    def test_failed_original_readback_never_permits_restore_despite_valid_stdout(self):
        for exit_code, timed_out in ((1, False), (None, True)):
            with self.subTest(exit_code=exit_code), tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                (output / 'safari-installation.json').write_text('{"verified": true}')
                result = {'exitCode': exit_code, 'timedOut': timed_out, 'stdout': 'dark\n', 'stderr': ''}
                with patch.object(safari, 'command', return_value=result) as command:
                    self.assertEqual(safari.prewarm(SIMULATOR, output), 1)
                    self.assertEqual(safari.restore(SIMULATOR, output), 0)
                self.assertEqual(command.call_count, 1)
                self.assertEqual(json.loads((output / 'safari-appearance-restore.json').read_text())['status'],
                                 'no_original_appearance')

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
