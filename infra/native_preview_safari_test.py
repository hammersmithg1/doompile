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
                    clock[0] += 29 if args[-1] == safari.SETTINGS else 20
                    return subprocess.CompletedProcess(args, 0, (args[-1] + ': 123\n').encode(), b'')
                self.assertLessEqual(timeout, 10)
                clock[0] += 9
                Path(args[-1]).write_bytes(PNG)
                return subprocess.CompletedProcess(args, 0, b'', b'')
            with patch.object(safari.subprocess, 'run', side_effect=run), \
                    patch.object(safari.time, 'monotonic', side_effect=lambda: clock[0]):
                self.assertEqual(safari.prewarm('device', output), 0)
            self.assertEqual(calls[0][0], ['xcrun', 'simctl', 'ui', 'device', 'appearance'])
            self.assertEqual(calls[1][0], ['xcrun', 'simctl', 'ui', 'device', 'appearance', 'light'])
            self.assertEqual(calls[3], (['xcrun', 'simctl', 'launch', 'device', 'com.apple.Preferences'], 30))
            self.assertEqual(calls[4], (['xcrun', 'simctl', 'launch', 'device', 'com.apple.mobilesafari'], 21))
            self.assertEqual(calls[5][0], ['xcrun', 'simctl', 'io', 'device', 'screenshot', str(output / 'safari-prewarm.png')])
            self.assertLessEqual(clock[0] - 100, 60)
            metadata = json.loads((output / 'safari-prewarm.json').read_text())
            self.assertEqual(metadata['processID'], 123)
            self.assertTrue(metadata['settingsLaunch']['ready'])
            self.assertEqual(metadata['settingsLaunch']['bundleIdentifier'], 'com.apple.Preferences')
            self.assertEqual(metadata['settingsLaunch']['processID'], 123)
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
                        if args[-1] == safari.SETTINGS:
                            return subprocess.CompletedProcess(args, 0, b'com.apple.Preferences: 456\n', b'')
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
        for mutation in ({}, {'simulatorUDID': 'other'},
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
                self.assertEqual(len(calls), 2 if mutation else 4)
                self.assertFalse(list(output.rglob('*.tmp')))

    def test_container_replacement_repairs_stale_config_and_preserves_fresh_request(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            self.appearance_session(output)
            first, second = output / REQUEST, output / SIMULATOR
            first.mkdir(); second.mkdir()
            (second / 'Documents').mkdir()
            current, clock = [first], [100.0]
            fresh = {'schema': 1, 'nonce': NONCE, 'simulatorUDID': SIMULATOR,
                     'requestID': REQUEST, 'action': 'dark'}
            original_write = safari.write_json
            def write_json(path, name, value):
                original_write(path, name, value)
                if path == first / 'Documents' and name.endswith('config.json'):
                    original_write(path, safari.APPEARANCE_PREFIX + 'request.json', {**fresh, 'nonce': 'old'})
            def sleep(_duration):
                self.assertFalse((first / 'Documents' / (safari.APPEARANCE_PREFIX + 'ack.json')).exists())
                current[0] = second
                clock[0] += 1.1
                original_write(second / 'Documents', safari.APPEARANCE_PREFIX + 'config.json',
                               {'nonce': 'old', 'simulatorUDID': 'wrong', 'appearance': 'dark'})
                original_write(second / 'Documents', safari.APPEARANCE_PREFIX + 'request.json', fresh)
            def run(args, *, capture_output, timeout):
                self.assertLessEqual(timeout, 3)
                data = str(current[0]).encode() if args[2] == 'get_app_container' else b'dark'
                return subprocess.CompletedProcess(args, 0, data, b'')
            with patch.object(safari.subprocess, 'run', side_effect=run), \
                    patch.object(safari, 'write_json', side_effect=write_json), patch.object(safari.signal, 'signal'), \
                    patch.object(safari.time, 'sleep', side_effect=sleep), \
                    patch.object(safari.time, 'monotonic', side_effect=lambda: clock[0]):
                self.assertEqual(safari.coordinate(SIMULATOR, output), 0)
            documents = second / 'Documents'
            self.assertEqual(json.loads((documents / (safari.APPEARANCE_PREFIX + 'request.json')).read_text()), fresh)
            self.assertEqual(json.loads((documents / (safari.APPEARANCE_PREFIX + 'config.json')).read_text()),
                             {'schema': 1, 'nonce': NONCE, 'simulatorUDID': SIMULATOR, 'appearance': 'light'})
            ack = json.loads((documents / (safari.APPEARANCE_PREFIX + 'ack.json')).read_text())
            self.assertEqual(ack['requestID'], REQUEST)
            self.assertEqual(ack['status'], 'applied')
            self.assertEqual(ack['discovery']['generations'], 2)
            self.assertEqual(ack['discovery']['configPublications'], 2)
            self.assertEqual(ack['discovery']['containerUUID'], str(__import__('uuid').UUID(second.name)))
            self.assertGreaterEqual(ack['discovery']['ignoredStaleRequests'], 1)

    def test_missing_config_is_republished_without_deleting_current_request(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            self.appearance_session(output)
            container = output / REQUEST
            container.mkdir()
            original_write, publications = safari.write_json, [0]
            fresh = {'schema': 1, 'nonce': NONCE, 'simulatorUDID': SIMULATOR,
                     'requestID': REQUEST, 'action': 'dark'}
            def write_json(path, name, value):
                original_write(path, name, value)
                if name.endswith('config.json'):
                    publications[0] += 1
                    if publications[0] == 1:
                        (path / name).unlink()
                        original_write(path, safari.APPEARANCE_PREFIX + 'request.json', fresh)
            def run(args, **_kwargs):
                return subprocess.CompletedProcess(args, 0, str(container).encode() if args[2] == 'get_app_container' else b'dark', b'')
            with patch.object(safari.subprocess, 'run', side_effect=run), \
                    patch.object(safari, 'write_json', side_effect=write_json), patch.object(safari.signal, 'signal'):
                self.assertEqual(safari.coordinate(SIMULATOR, output), 0)
            self.assertEqual(publications[0], 2)
            self.assertEqual(json.loads((container / 'Documents' / (safari.APPEARANCE_PREFIX + 'request.json')).read_text()), fresh)

    def test_stopped_coordinator_preserves_discovery_and_last_cli_status(self):
        for found in (False, True):
            with self.subTest(found=found), tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                self.appearance_session(output)
                container = output / REQUEST
                container.mkdir()
                handlers = {}
                def register(number, handler):
                    handlers[number] = handler
                def run(args, **_kwargs):
                    return subprocess.CompletedProcess(args, 0 if found else 70,
                        str(container).encode() if found else b'', b'sentinel-private-error')
                def sleep(_duration):
                    handlers[safari.signal.SIGTERM](safari.signal.SIGTERM, None)
                with patch.object(safari.subprocess, 'run', side_effect=run), \
                        patch.object(safari.signal, 'signal', side_effect=register), patch.object(safari.time, 'sleep', side_effect=sleep):
                    self.assertEqual(safari.coordinate(SIMULATOR, output), 0)
                text = (output / 'safari-appearance-coordinator.json').read_text()
                state = json.loads(text)
                self.assertEqual(state['status'], 'stopped')
                self.assertEqual(state['discovery']['containerFound'], found)
                self.assertEqual(state['discovery']['configPublications'], 1 if found else 0)
                self.assertEqual(state['discovery']['lastCLIStatus']['exitCode'], 0 if found else 70)
                self.assertNotIn('sentinel-private-error', text)

    def test_inflight_discovery_and_dark_ack_leave_margin_inside_fifteen_seconds(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            self.appearance_session(output)
            container = output / REQUEST
            documents = container / 'Documents'
            documents.mkdir(parents=True)
            safari.write_json(documents, safari.APPEARANCE_PREFIX + 'request.json',
                {'schema': 1, 'nonce': NONCE, 'simulatorUDID': SIMULATOR, 'requestID': REQUEST, 'action': 'dark'})
            clock, calls = [100.0], []
            def run(args, *, capture_output, timeout):
                self.assertEqual(timeout, 3)
                clock[0] += 3
                calls.append(args)
                return subprocess.CompletedProcess(args, 0, str(container).encode() if args[2] == 'get_app_container' else b'dark', b'')
            with patch.object(safari.subprocess, 'run', side_effect=run), patch.object(safari.signal, 'signal'), \
                    patch.object(safari.time, 'monotonic', side_effect=lambda: clock[0]):
                self.assertEqual(safari.coordinate(SIMULATOR, output), 0)
            self.assertEqual(len(calls), 4)
            self.assertEqual(clock[0] - 100, 12)
            self.assertLess(clock[0] - 100, 15)

    def test_missing_container_discovery_honors_one_second_cadence(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            self.appearance_session(output)
            clock, lookups, handlers = [100.0], [], {}
            def run(args, **_kwargs):
                lookups.append(clock[0])
                return subprocess.CompletedProcess(args, 70, b'', b'')
            def sleep(duration):
                clock[0] += duration
                if clock[0] >= 102.5:
                    handlers[safari.signal.SIGTERM](safari.signal.SIGTERM, None)
            with patch.object(safari.subprocess, 'run', side_effect=run), \
                    patch.object(safari.signal, 'signal', side_effect=lambda number, handler: handlers.update({number: handler})), \
                    patch.object(safari.time, 'monotonic', side_effect=lambda: clock[0]), patch.object(safari.time, 'sleep', side_effect=sleep):
                self.assertEqual(safari.coordinate(SIMULATOR, output), 0)
            self.assertEqual(lookups, [100.0, 101.0, 102.0])

    def test_dark_ack_uses_successful_actual_readback_despite_setter_error(self):
        cases = [(False, 0, 'light', 0, 1), (True, None, 'dark', 0, 0),
                 (False, 7, 'dark', 0, 0), (True, None, 'light', 0, 1),
                 (True, None, 'unknown', 0, 1), (False, 0, 'dark', 7, 1)]
        for setter_timeout, setter_exit, mode, getter_exit, expected in cases:
            with self.subTest(case=(setter_timeout, setter_exit, mode, getter_exit)), tempfile.TemporaryDirectory() as directory:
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
                def run(args, *, capture_output, timeout):
                    self.assertLessEqual(timeout, 3)
                    if args[2] == 'get_app_container':
                        return subprocess.CompletedProcess(args, 0, str(container).encode(), b'')
                    if len(args) == 6:
                        if setter_timeout:
                            raise subprocess.TimeoutExpired(args, timeout)
                        return subprocess.CompletedProcess(args, setter_exit, b'', b'')
                    return subprocess.CompletedProcess(args, getter_exit, mode.encode(), b'')
                with patch.object(safari.subprocess, 'run', side_effect=run), \
                        patch.object(safari, 'write_json', side_effect=write_json), patch.object(safari.signal, 'signal'):
                    self.assertEqual(safari.coordinate(SIMULATOR, output), expected)
                ack = json.loads((output / 'safari-appearance-coordinator.json').read_text())
                self.assertEqual(ack['status'], 'applied' if expected == 0 else 'failed')
                self.assertEqual(ack['set']['timedOut'], setter_timeout)
                self.assertEqual(ack['set']['exitCode'], setter_exit)

    def test_restore_skips_setter_when_already_original_and_is_idempotent(self):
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
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][-1], 'appearance')
            evidence = json.loads((output / 'safari-appearance-restore.json').read_text())
            self.assertEqual(evidence['action'], 'already_original')
            self.assertNotIn('set', evidence)
            self.assertEqual(evidence['status'], 'restored')
            self.assertEqual(evidence['nonce'], NONCE)
            # Missing/failed original readback never permits a theme mutation.
            (output / 'safari-prewarm.json').unlink()
            with patch.object(safari.subprocess, 'run') as command:
                self.assertEqual(safari.restore(SIMULATOR, output), 0)
                command.assert_not_called()

    def test_restore_authority_is_successful_final_readback_including_setter_timeout(self):
        cases = [(False, 'dark', 0, 0), (True, 'dark', 0, 0),
                 (False, 'light', 0, 1), (True, 'unknown', 0, 1), (False, 'dark', 7, 1)]
        for setter_timeout, final_mode, final_exit, expected in cases:
            with self.subTest(case=(setter_timeout, final_mode, final_exit)), tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                self.appearance_session(output)
                calls = []
                def run(args, *, capture_output, timeout):
                    calls.append(args)
                    self.assertLessEqual(timeout, 3)
                    if len(args) == 6:
                        self.assertEqual(args[-1], 'dark')
                        if setter_timeout:
                            raise subprocess.TimeoutExpired(args, timeout)
                        return subprocess.CompletedProcess(args, 0, b'', b'')
                    return subprocess.CompletedProcess(args, 0 if len(calls) == 1 else final_exit,
                        ('light' if len(calls) == 1 else final_mode).encode(), b'')
                with patch.object(safari.subprocess, 'run', side_effect=run):
                    self.assertEqual(safari.restore(SIMULATOR, output), expected)
                self.assertEqual(len(calls), 3)
                evidence = json.loads((output / 'safari-appearance-restore.json').read_text())
                self.assertEqual(evidence['action'], 'restore_original')
                self.assertEqual(evidence['set']['timedOut'], setter_timeout)
                self.assertEqual(evidence['status'], 'restored' if expected == 0 else 'failed')

    def test_settings_launch_requires_success_and_unique_pid_without_raw_stderr(self):
        for code, stdout, timed_out in ((70, b'', False), (0, b'no PID', False),
                                       (0, b'com.apple.Preferences: 1\ncom.apple.Preferences: 2\n', False),
                                       (None, b'', True)):
            with self.subTest(code=code, stdout=stdout), tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                (output / 'safari-installation.json').write_text('{"verified": true}')
                def run(args, *, capture_output, timeout):
                    if args[2] == 'ui':
                        return subprocess.CompletedProcess(args, 0, b'light', b'')
                    if args[2] == 'launch':
                        if args[-1] == safari.SETTINGS:
                            if timed_out:
                                raise subprocess.TimeoutExpired(args, timeout)
                            return subprocess.CompletedProcess(args, code, stdout, b'sentinel-private')
                        return subprocess.CompletedProcess(args, 0, b'com.apple.mobilesafari: 123', b'')
                    Path(args[-1]).write_bytes(PNG)
                    return subprocess.CompletedProcess(args, 0, b'', b'')
                with patch.object(safari.subprocess, 'run', side_effect=run):
                    self.assertEqual(safari.prewarm(SIMULATOR, output), 1)
                text = (output / 'safari-prewarm.json').read_text()
                metadata = json.loads(text)
                self.assertFalse(metadata['ready'])
                self.assertFalse(metadata['settingsLaunch']['ready'])
                self.assertEqual(metadata['reason'], 'settings_launch_not_verified')
                self.assertNotIn('sentinel-private', text)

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
