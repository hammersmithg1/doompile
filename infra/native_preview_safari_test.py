"""Exercise bounded public Safari setup and independent fallback evidence."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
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
                    clock[0] += 8
                    return subprocess.CompletedProcess(args, 0, b'light\n' if len(args) == 5 else b'', b'')
                if args[2] == 'launch':
                    clock[0] += 41
                    return subprocess.CompletedProcess(args, 0, (args[-1] + ': 123\n').encode(), b'')
                self.assertLessEqual(timeout, 10)
                clock[0] += 9
                Path(args[-1]).write_bytes(PNG)
                return subprocess.CompletedProcess(args, 0, b'', b'')
            with patch.object(safari.subprocess, 'run', side_effect=run), \
                    patch.object(safari.time, 'monotonic', side_effect=lambda: clock[0]):
                self.assertEqual(safari.prewarm('device', output), 0)
            self.assertEqual(calls[0][0], ['xcrun', 'simctl', 'ui', 'device', 'appearance'])
            self.assertEqual(calls[0][1], 8)
            self.assertEqual(calls[1], (['xcrun', 'simctl', 'launch', 'device', 'com.apple.Preferences'], 42))
            self.assertEqual(calls[2][0], ['xcrun', 'simctl', 'io', 'device', 'screenshot', str(output / 'safari-prewarm.png')])
            self.assertLessEqual(clock[0] - 100, 60)
            metadata = json.loads((output / 'safari-prewarm.json').read_text())
            self.assertEqual(len(calls), 3)
            self.assertEqual(metadata['lightSet'], {'skipped': True, 'reason': 'already_light'})
            self.assertEqual(metadata['lightReadback'], metadata['originalReadback'])
            self.assertTrue(metadata['settingsLaunch']['ready'])
            self.assertEqual(metadata['settingsLaunch']['bundleIdentifier'], 'com.apple.Preferences')
            self.assertEqual(metadata['settingsLaunch']['processID'], 123)
            self.assertEqual(metadata['readiness'], 'public_cli_settings_only')
            self.assertTrue(metadata['safariLaunchDeferred'])
            self.assertFalse(any(args[-1] == safari.SAFARI for args, _ in calls))
            self.assertEqual(metadata['screenshot']['sha256'], hashlib.sha256(PNG).hexdigest())
            self.assertFalse((output / 'captures').exists())

    def test_deferred_settings_verifies_only_the_session_and_never_issues_a_launch(self):
        for installed, mode, succeeds in ((True, 'light', True), (False, 'light', False), (True, 'unknown', False)):
            with self.subTest(installed=installed, mode=mode), tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                safari.write_json(output, 'safari-installation.json', {'verified': installed})
                calls = []
                def run(args, *, capture_output, timeout):
                    calls.append(args[2])
                    self.assertTrue(capture_output)
                    if args[2] == 'io':
                        Path(args[-1]).write_bytes(PNG)
                    else:
                        self.assertEqual(args, ['xcrun', 'simctl', 'ui', SIMULATOR, 'appearance'])
                    return subprocess.CompletedProcess(args, 0, mode.encode(), b'sentinel-private')
                with patch.object(safari.subprocess, 'run', side_effect=run):
                    self.assertEqual(safari.prewarm(SIMULATOR, output, defer_settings=True), 0 if succeeds else 1)
                raw = (output / 'safari-prewarm.json').read_text()
                self.assertNotIn('sentinel-private', raw)
                session = json.loads(raw)
                self.assertNotIn('launch', calls)
                if succeeds:
                    self.assertEqual(calls, ['ui', 'io'])
                    self.assertTrue(session['settingsLaunch']['deferred'])
                    self.assertFalse(session['settingsLaunch']['ready'])
                    self.assertEqual(safari.verified_config(SIMULATOR, output)['appearance'], 'light')
                    safari.write_json(output, 'safari-installation.json', {'verified': False})
                with self.assertRaises((ValueError, KeyError)):
                    safari.verified_config(SIMULATOR, output)

    def test_original_dark_requires_actual_light_readback_and_preserves_setter_status(self):
        cases = [(False, 'light', 0, 0), (True, 'light', 0, 0),
                 (False, 'dark', 0, 1), (False, 'unknown', 0, 1), (False, 'light', 7, 1)]
        for setter_timeout, final_mode, final_exit, expected in cases:
            with self.subTest(case=(setter_timeout, final_mode, final_exit)), tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                (output / 'safari-installation.json').write_text('{"verified": true}')
                calls = []
                def run(args, *, capture_output, timeout):
                    calls.append(args)
                    if args[2] == 'ui':
                        self.assertEqual(timeout, 8)
                        if len(calls) == 1:
                            return subprocess.CompletedProcess(args, 0, b'dark', b'')
                        if len(args) == 6:
                            self.assertEqual(args[-1], 'light')
                            if setter_timeout:
                                raise subprocess.TimeoutExpired(args, timeout)
                            return subprocess.CompletedProcess(args, 0, b'', b'')
                        return subprocess.CompletedProcess(args, final_exit, final_mode.encode(), b'')
                    if args[2] == 'launch':
                        return subprocess.CompletedProcess(args, 0, b'com.apple.Preferences: 123', b'')
                    Path(args[-1]).write_bytes(PNG)
                    return subprocess.CompletedProcess(args, 0, b'', b'')
                with patch.object(safari.subprocess, 'run', side_effect=run):
                    self.assertEqual(safari.prewarm(SIMULATOR, output), expected)
                evidence = json.loads((output / 'safari-prewarm.json').read_text())
                self.assertEqual(evidence['lightSet']['timedOut'], setter_timeout)
                self.assertEqual(evidence['lightReadback']['appearance'], final_mode if final_mode != 'unknown' else None)
                self.assertEqual(any(call[2] == 'launch' for call in calls), expected == 0)

    def appearance_session(self, output):
        safari.write_json(output, 'safari-prewarm.json', {
            'schema': 1, 'simulatorUDID': SIMULATOR, 'nonce': NONCE,
            'originalAppearance': 'dark', 'ready': True,
            'originalReadback': {'exitCode': 0, 'timedOut': False, 'appearance': 'dark'},
            'lightReadback': {'exitCode': 0, 'timedOut': False, 'appearance': 'light'},
        })

    def deferred_session(self, output, elapsed):
        self.appearance_session(output)
        session = json.loads((output / 'safari-prewarm.json').read_text())
        safari.write_json(output, 'safari-installation.json', {'verified': True})
        safari.write_json(output, 'safari-prewarm.json', {
            **session, 'prewarmElapsedMs': elapsed, 'readiness': 'verified_appearance_before_settings_ui'})

    def test_preparation_charges_both_the_original_readback_and_the_host_screenshot(self):
        for elapsed in (4.1321, 60):
            with self.subTest(elapsed=elapsed), tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                safari.write_json(output, 'safari-installation.json', {'verified': True})
                clock = [0]
                def run(args, *, capture_output, timeout):
                    if args[2] == 'ui':
                        clock[0] += 3
                        return subprocess.CompletedProcess(args, 0, b'light', b'')
                    self.assertEqual(args[2], 'io')
                    clock[0] = elapsed
                    return subprocess.CompletedProcess(args, 0, b'', b'')
                with patch.object(safari.subprocess, 'run', side_effect=run), \
                        patch.object(safari.time, 'monotonic', side_effect=lambda: clock[0]):
                    self.assertEqual(safari.prewarm(SIMULATOR, output, defer_settings=True), int(elapsed == 60))
                if elapsed == 60:
                    with self.assertRaises(ValueError):
                        safari.verified_config(SIMULATOR, output)
                else:
                    self.assertEqual(safari.verified_config(SIMULATOR, output)['prewarmElapsedMs'], 4133)
        for missing in (None, True, 1.5, -1, 60_000):
            with self.subTest(missing=missing), tempfile.TemporaryDirectory() as directory:
                self.deferred_session(Path(directory), missing)
                with self.assertRaises(ValueError):
                    safari.verified_config(SIMULATOR, Path(directory))

    def test_safari_charges_prewarm_and_both_tests_to_one_budget_in_the_same_session(self):
        def passed(case, seconds):
            return f"Test Case '-[DoompileUITests.PreviewTests testSafari{case}Preview]' passed ({seconds} seconds)."
        settings, search, recovery = passed("Permissions", "57.997"), passed("Search", 180), passed("SearchRecovery", "168.7")
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            self.deferred_session(output, 2003)
            def run(lines, scenario="safari", **changes):
                safari.write_json(output, 'safari-appearance-coordinator.json', {
                    'schema': 1, 'nonce': NONCE, 'simulatorUDID': SIMULATOR, 'status': 'applied',
                    'actions': {name: {'status': 'applied'} for name in ('launch_safari', 'dark')}, **changes})
                (output / 'test.log').write_text('\n'.join(lines))
                return safari.check_cases(SIMULATOR, output, scenario)
            self.assertEqual(run([settings, search]), 0)
            self.assertEqual(run([settings, recovery], 'safari-recovery'), 0)
            # Prewarm + Settings used 67 s. The real interaction, including
            # restoring the provider, now has 173 s available to the millisecond.
            slower = passed("Permissions", "64.997")
            self.assertEqual(run([slower, passed("Search", "173")]), 0)
            self.assertEqual(run([slower, recovery], 'safari-recovery'), 0)
            self.assertEqual(run([passed("Permissions", "180"), passed("Search", "57.997")]), 0)
            for lines in ([settings], [search], [search, settings], [settings, recovery], [settings, search, search],
                          [settings.replace("passed", "failed"), settings, search],
                          [settings, search.replace("passed", "skipped"), search],
                          [passed("Permissions", "57.998"), search], [settings, passed("Search", "180.001")],
                          [slower, passed("Search", "173.001")], [passed("Permissions", "180.001"), passed("Search", 1)],
                          [passed("Permissions", 1), passed("Search", "180.001")],
                          [passed("Permissions", 0), search], [slower, passed("Search", 0)]):
                with self.subTest(lines=lines), self.assertRaises(ValueError):
                    run(lines)
            for rejected in ({'nonce': 'stale'}, {'simulatorUDID': REQUEST}, {'actions': {}}, {'status': 'failed'}):
                with self.subTest(rejected=rejected), self.assertRaises(ValueError):
                    run([settings, search], **rejected)

    def test_one_use_session_reaches_only_the_verified_driver_before_any_container_lookup(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            self.appearance_session(output)
            source = output / 'DoompilePreview-ios.xctestrun'
            target = {'TestBundlePath': '__TESTHOST__/PlugIns/DoompileUITests.xctest',
                      'TestingEnvironmentVariables': {'KEEP': 'yes'}}
            original = plistlib.dumps({'TestConfigurations': [{'TestTargets': [target]}]})
            source.write_bytes(original)
            with patch.object(safari.subprocess, 'run') as command:
                self.assertEqual(safari.prepare_driver(SIMULATOR, output, source), 0)
                command.assert_not_called()
            self.assertEqual(source.read_bytes(), original)
            driver = output / 'SafariTest.xctestrun'
            copy = plistlib.loads(driver.read_bytes())
            variables = copy['TestConfigurations'][0]['TestTargets'][0]['TestingEnvironmentVariables']
            session = json.loads(variables.pop('DOOMPILE_PREVIEW_SAFARI_SESSION'))
            self.assertEqual(session, {'nonce': NONCE, 'schema': 1, 'simulatorUDID': SIMULATOR, 'appearance': 'light'})
            self.assertEqual(copy, plistlib.loads(original))
            with self.assertRaises(FileExistsError):
                safari.prepare_driver(SIMULATOR, output, source)

    def test_no_driver_on_mismatched_host_invalid_readback_or_ambiguous_xctest_target(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            self.appearance_session(output)
            prewarm = json.loads((output / 'safari-prewarm.json').read_text())
            source = output / 'DoompilePreview-ios.xctestrun'
            target = {'TestBundlePath': '__TESTHOST__/PlugIns/DoompileUITests.xctest'}
            driver = output / 'SafariTest.xctestrun'
            for change in ({'ready': False}, {'simulatorUDID': REQUEST}, {'nonce': 'wrong'}, {'schema': 2},
                           {'originalReadback': {}}) + tuple({'lightReadback': {**prewarm['lightReadback'], **field}}
                                                            for field in ({'timedOut': True}, {'exitCode': 1}, {'appearance': 'dark'})):
                source.write_bytes(plistlib.dumps({'runner': target}))
                safari.write_json(output, 'safari-prewarm.json', {**prewarm, **change})
                with self.assertRaises(ValueError):
                    safari.prepare_driver(SIMULATOR, output, source)
                self.assertFalse(driver.exists())
            self.appearance_session(output)
            for targets in ([], [target, target], [{'TestBundlePath': '__TESTHOST__/Other.xctest'}],
                            [{**target, 'TestingEnvironmentVariables': {'DOOMPILE_PREVIEW_SAFARI_SESSION': 'old'}}]):
                source.write_bytes(plistlib.dumps({'TestTargets': targets}))
                with self.assertRaises(ValueError):
                    safari.prepare_driver(SIMULATOR, output, source)
                self.assertFalse(driver.exists())

    def run_protocol(self, output, *, first_mutation=None, launch_exit=0, launch_stdout=b'com.apple.mobilesafari: 321',
                     launch_timeout=False, dark_mode='dark', dark_exit=0, setter_timeout=False, replace=False,
                     wait_after_launch=False, stopped=False, clocked=False, delayed_container=False,
                     binding_nonce=None, set_seconds=8, read_seconds=None, grant_receipt=None,
                     initial_timeouts=0, on_sleep=None):
        if grant_receipt is not None:
            self.deferred_session(output, 3005)
        else:
            self.appearance_session(output)
        first, second = output / REQUEST, output / SIMULATOR
        first.mkdir(); second.mkdir()
        current, clock, calls, handlers = [first], [100.0], [], {}
        launch_id, dark_id = REQUEST, SIMULATOR
        fresh = {'schema': 1, 'nonce': NONCE, 'simulatorUDID': SIMULATOR,
                 'requestID': launch_id, 'action': 'launch_safari', 'url': 'https://must-not-be-opened.invalid'}
        original_write, acknowledgements = safari.write_json, []
        awaiting_dark = [False]
        def write_json(path, name, value):
            original_write(path, name, value)
            if name.endswith('config.json') and path == first / 'Documents':
                if grant_receipt is not None and grant_receipt != 'absent':
                    original_write(path, safari.APPEARANCE_PREFIX + 'permissions.json', {**value, **grant_receipt})
                if binding_nonce is not None:
                    original_write(path, safari.APPEARANCE_PREFIX + 'binding.json', {**value, 'nonce': binding_nonce})
                else:
                    original_write(path, safari.APPEARANCE_PREFIX + 'request.json', {**fresh, **(first_mutation or {})})
            if name.endswith('ack.json'):
                acknowledgements.append((dict(value), clock[0]))
                if value['action'] == 'launch_safari' and value['status'] == 'applied':
                    if stopped:
                        handlers[safari.signal.SIGTERM](safari.signal.SIGTERM, None)
                    elif wait_after_launch:
                        awaiting_dark[0] = True
                    elif replace:
                        first.rename(output / 'detached')
                        current[0] = second
                        (second / 'Documents').mkdir()
                        original_write(second / 'Documents', safari.APPEARANCE_PREFIX + 'config.json', {'nonce': 'old'})
                        original_write(second / 'Documents', safari.APPEARANCE_PREFIX + 'request.json',
                                       {**fresh, 'action': 'dark', 'requestID': dark_id})
                    else:
                        original_write(path, safari.APPEARANCE_PREFIX + 'request.json',
                                       {**fresh, 'action': 'dark', 'requestID': dark_id})
        def sleep(duration):
            clock[0] += 50 if awaiting_dark[0] else duration
            if on_sleep:
                on_sleep(clock[0])
            if awaiting_dark[0]:
                # The launch request remains in place for one poll. It must not
                # execute twice, and this long delay must not restart IPC polls.
                awaiting_dark[0] = False
                original_write(current[0] / 'Documents', safari.APPEARANCE_PREFIX + 'request.json',
                               {**fresh, 'action': 'dark', 'requestID': dark_id})
            elif binding_nonce is not None and clock[0] >= 104 and not acknowledgements:
                original_write(current[0] / 'Documents', safari.APPEARANCE_PREFIX + 'request.json', fresh)
            elif first_mutation and first_mutation.get('nonce') == 'stale':
                original_write(current[0] / 'Documents', safari.APPEARANCE_PREFIX + 'request.json', fresh)
        def run(args, *, capture_output, timeout):
            calls.append(args)
            setter = args[2] == 'ui' and len(args) == 6
            readback = args[2] == 'ui' and len(args) == 5
            maximum = 25 if args[2] == 'launch' else 8 if setter else 3
            if readback:
                maximum = 14 - (3 if replace and clocked else 0) - (set_seconds if clocked else 0)
            self.assertEqual(timeout, maximum)
            if clocked:
                duration = set_seconds if setter else read_seconds if readback and read_seconds is not None else maximum
                clock[0] += min(timeout, duration)
                if duration > timeout:
                    raise subprocess.TimeoutExpired(args, timeout)
            if args[2] == 'get_app_container':
                if len(calls) <= initial_timeouts or (delayed_container and len(calls) <= 2):
                    raise subprocess.TimeoutExpired(args, timeout)
                if delayed_container and len(calls) == 3:
                    return subprocess.CompletedProcess(args, 149, b'', b'sentinel-private')
                return subprocess.CompletedProcess(args, 0, str(current[0]).encode(), b'')
            if args[2] == 'launch':
                self.assertEqual(args, ['xcrun', 'simctl', 'launch', SIMULATOR, 'com.apple.mobilesafari'])
                if launch_timeout:
                    raise subprocess.TimeoutExpired(args, timeout)
                return subprocess.CompletedProcess(args, launch_exit, launch_stdout, b'sentinel-private')
            self.assertEqual(args[:5], ['xcrun', 'simctl', 'ui', SIMULATOR, 'appearance'])
            if len(args) == 6 and setter_timeout:
                raise subprocess.TimeoutExpired(args, timeout)
            return subprocess.CompletedProcess(args, dark_exit if len(args) == 5 else 0,
                                               dark_mode.encode() if len(args) == 5 else b'', b'')
        with patch.object(safari.subprocess, 'run', side_effect=run), patch.object(safari, 'write_json', side_effect=write_json), \
                patch.object(safari.signal, 'signal', side_effect=lambda number, handler: handlers.update({number: handler})), \
                patch.object(safari.time, 'time', side_effect=lambda: clock[0]), \
                patch.object(safari.time, 'monotonic', side_effect=lambda: clock[0]), patch.object(safari.time, 'sleep', side_effect=sleep):
            result = safari.coordinate(SIMULATOR, output)
        return result, calls, acknowledgements, json.loads((output / 'safari-appearance-coordinator.json').read_text())

    def test_live_launch_and_dark_require_the_settings_receipt_for_the_exact_deferred_session(self):
        for receipt in ({}, 'absent', {'nonce': 'old'}, {'simulatorUDID': REQUEST}, {'prewarmElapsedMs': 0}):
            with self.subTest(receipt=receipt), tempfile.TemporaryDirectory() as directory:
                result, calls, acks, _ = self.run_protocol(Path(directory), grant_receipt=receipt)
                self.assertEqual(result, int(bool(receipt)))
                self.assertEqual(acks[0][0]['status'], 'rejected' if receipt else 'applied')
                self.assertEqual(sum(call[2] == 'launch' for call in calls), int(not receipt))
        with tempfile.TemporaryDirectory() as directory:
            result, calls, acks, _ = self.run_protocol(Path(directory), grant_receipt={}, replace=True)
            self.assertEqual(result, 1)
            self.assertEqual([ack['status'] for ack, _ in acks], ['applied', 'rejected'])
            self.assertFalse(any(call[2] == 'ui' for call in calls))

    def test_safari_runner_validates_before_writes_and_binds_the_live_bridge_before_commands(self):
        source = (ROOT / 'apps/native/PreviewTests.swift').read_text()
        probe = source.split('private func runSafariSearchPreview(', 1)[1].split('private func document()', 1)[0]
        self.assertIn('executionTimeAllowance = 180', probe)
        self.assertIn('XCTWaiter.wait(for: [configured], timeout: 8)', probe)
        load = probe.split('func loadAppearanceSession()', 1)[1].split('func requestSafariDarkAppearance', 1)[0]
        self.assertIn('environment["DOOMPILE_PREVIEW_SAFARI_SESSION"]', load)
        self.assertIn('selected != actual', load)
        self.assertIn('!nonceValid', load)
        self.assertIn('config["appearance"] as? String != "light"', load)
        action = probe.split('func requestSafariAction(', 1)[1]
        self.assertLess(action.index('appearanceJSON("config")'), action.index('NSDictionary(dictionary: config).isEqual(to: published)'))
        self.assertLess(action.index('XCTWaiter.wait(for: [configured]'), action.index('data.write(to: appearanceFile("request")'))
        setup = probe.split('func reveal(_ element:', 1)[1]
        self.assertLess(setup.index('environment["SIMULATOR_UDID"]'), setup.index('settings.activate()'))
        gate = setup.index('guard loadAppearanceSession() else { return }')
        for change in ('app.launch()', 'permissions.tap()', 'settings.activate()', 'extensionRow.tap()',
                       'actualSwitch : enabled).tap()', 'allow(websites)', 'chooseProvider(restoring: false)'):
            self.assertLess(gate, setup.index(change))
        detail = setup.index('XCTWaiter.wait(for: [detail]')
        for control in ('settings.navigationBars[extensionName]', 'row("Doompile")', 'settings.switches["Allow Extension"]'):
            self.assertIn(control, setup[:detail])
        self.assertLess(detail, setup.index('actualSwitch : enabled).tap()'))
        self.assertLess(setup.index('chooseProvider(restoring: false)'), setup.index('permissions.tap()'))
        self.assertLess(setup.index('allow(websites)'), setup.index('guard prepareSafariNavigation()'))
        self.assertIn('appearanceFile("binding")', load)
        self.assertLess(action.index('updates.activate()'), action.index('data.write(to: appearanceFile("request")'))
        self.assertIn('started + .seconds(action == "launch_safari" ? 30 : 15)', action)
        self.assertIn('changed.wait(timeout: deadline)', action)
        self.assertIn('reply["requestID"] as? String == requestID', action)
        self.assertIn('guard observed <= deadline', action)
        self.assertIn('defer { updates.cancel() }', action)
        self.assertIn('guard chooseProvider(restoring: false)', setup)
        selection = probe.split('func chooseProvider(restoring:', 1)[1].split('func stableSettingsRow(', 1)[0]
        self.assertIn('"identifier == %@ AND label == %@ AND enabled == true"', selection)
        self.assertIn('"agentic-search-open", extensionName + ", " + title', selection)
        self.assertLess(selection.index('back.tap()'), selection.index('saved.waitForExistence(timeout: 5)'))
        self.assertIn('let selected = "Выбрано в Doompile."', probe)
        self.assertIn('let granted = "Общий доступ разрешён"', probe)
        self.assertIn('let status = "Общее разрешение выдано."', probe)
        self.assertIn('(0..<60_000).contains(prewarmMs)', setup)
        self.assertIn('let extensionRow = settings.buttons.matching(', setup)
        self.assertIn('"app.doompile.safari", extensionName', setup)
        self.assertLess(setup.index('guard stableSettingsRow(extensionRow'), setup.index('extensionRow.tap()'))
        self.assertIn('previous == current.frame && element.isHittable', probe)
        self.assertLess(setup.index('allow(websites)'), setup.index('proof.write(to: receipt'))
        self.assertLess(setup.index('granted.exists'), setup.index('proof.write(to: receipt'))
        self.assertLess(setup.index('isEqual(to: granted)'), setup.index('app.launch()'))
        self.assertIn('address.host?.lowercased() == "giga.chat"', probe)
        self.assertIn(r'display.hasPrefix("\u{200E}")', probe)
        self.assertIn('!isGigaAddress("giga.chat.invalid")', probe)

    def test_safari_retries_only_a_failed_read_and_isolates_the_article_from_the_redirect(self):
        source = (ROOT / 'apps/native/PreviewTests.swift').read_text()
        probe = source.split('private func runSafariSearchPreview(', 1)[1].split('private func document()', 1)[0]
        recovery, popup = probe.split('        if recovery {', 1)[1].split('        func onGigaChat()', 1)
        self.assertEqual(recovery.count('addingTimeInterval(40)'), 1)
        self.assertEqual(recovery.count('awaitSafariPage(until: until'), 2)
        before, after = recovery.split('readRetry.tap()')
        self.assertIn('warning == readText', before)
        self.assertIn('containing(.staticText, identifier: readText)', before)
        self.assertIn('currentWarning() == readText', before)
        self.assertIn('currentWarning() == timeoutText', after)
        self.assertIn('cancel.tap()', after)
        self.assertNotIn('retry.tap()', recovery)
        for probe, surface in ((recovery, 'recovery'), (popup, 'popup')):
            self.assertEqual(probe.count('surface: "' + surface + '"'), 2)
        # Safari's Reader Available banner can hide the address just
        # before the first-use tip appears. Looking up an absent field
        # with snapshot() retries across both transitions.
        self.assertLess(popup.index('field.exists'), popup.index('field.snapshot()'))
        self.assertIn('awaitSafariPage(until: Date().addingTimeInterval(20)', popup)
        article = popup.split('let article = safari.webViews.firstMatch', 1)[1].split(
            'evidence("safari-popup-article-fixture"', 1)[0]
        self.assertIn('NSPredicate(format: "label == %@", articleHeading)', article)
        self.assertIn('heading.exists && finitePositive(article.frame) && onGigaChat()', article)
        self.assertNotIn('pageControls(article,', article)
        close = popup.index('closeOwnedTab(beforeSearch: true)')
        self.assertLess(popup.index('capturePopupFooter(theme: "dark")'), close)
        self.assertLess(close, popup.index('safari.open(URL(string: "https://www.google.com'))
        self.assertLess(popup.index('observedSearchRedirect = true'), popup.index('closeOwnedTab()'))

    def test_delayed_container_records_publication_and_keeps_launch_and_dark_ordered(self):
        with tempfile.TemporaryDirectory() as directory:
            result, calls, acks, receipt = self.run_protocol(Path(directory), clocked=True, delayed_container=True)
            self.assertEqual(result, 0)
            self.assertEqual([call[2] for call in calls[:5]], ['get_app_container'] * 4 + ['launch'])
            self.assertEqual([ack['action'] for ack, _ in acks], ['launch_safari', 'dark'])
            discovery = receipt['discovery']
            self.assertEqual(discovery['lookupTimeouts'], 2)
            self.assertEqual(discovery['lookupFailures'], 1)
            self.assertEqual(discovery['configPublications'], 1)
            # The runner starts at t=100. Two slow lookups, a not-yet-installed
            # runner and a successful lookup publish after the early 8s window.
            self.assertEqual(discovery['firstPublishedAtMs'], 115000)
            self.assertEqual(discovery['lastPublishedAtMs'], 115000)
            self.assertNotIn('sentinel-private', json.dumps(receipt))

    def test_cold_lookup_backoff_is_bounded_without_xctest_output_and_skips_legacy_sessions(self):
        for grant, expected in (({}, 132000), (None, 123000)):
            with self.subTest(grant=grant), tempfile.TemporaryDirectory() as directory:
                result, calls, acks, receipt = self.run_protocol(
                    Path(directory), clocked=True, initial_timeouts=5, grant_receipt=grant)
                self.assertEqual(result, 0)
                # Six 3s lookups. The first two pauses last 1s, then 4s
                # during cold UI setup. Legacy sessions retain all 1s pauses.
                self.assertEqual(receipt['discovery']['firstPublishedAtMs'], expected)
                self.assertEqual([call[2] for call in calls], ['get_app_container'] * 6 + ['launch', 'ui', 'ui'])
                self.assertEqual([ack['status'] for ack, _ in acks], ['applied', 'applied'])

    def test_only_a_fresh_complete_permissions_start_shortens_backoff_and_never_grants_access(self):
        start = b"Test Case '-[DoompileUITests.PreviewTests testSafariPermissionsPreview]' started."
        for grant, oversized in (({}, False), ('absent', False), ({}, True)):
            with self.subTest(grant=grant, oversized=oversized), tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                log = output / 'test.log'
                log.write_bytes(start + b'\n')
                os.utime(log, (1, 1))
                def advance(now):
                    if now == 111.5:
                        log.write_bytes(b'')  # xcodebuild truncates the previous output.
                    elif now == 112:
                        padding = b'x' * (16 * 1024 if oversized else 0)
                        log.write_bytes(padding + b'sentinel-private ' + start + b'\n' + start)
                    elif now == 113:
                        with log.open('ab') as stream:
                            stream.write(b'\r\n')
                    else:
                        return
                    stamp = (output / 'safari-prewarm.json').stat().st_mtime + now
                    os.utime(log, (stamp, stamp))
                result, calls, acks, receipt = self.run_protocol(
                    output, clocked=True, initial_timeouts=5, grant_receipt=grant, on_sleep=advance)
                # The exact line arrives at t=113 in a pause scheduled until
                # t=115. Look up immediately and keep the original 1s cadence.
                self.assertEqual(receipt['discovery']['firstPublishedAtMs'], 132000 if oversized else 124000)
                self.assertNotIn('sentinel-private', json.dumps(receipt))
                self.assertEqual(result, int(grant == 'absent'))
                self.assertEqual(acks[0][0]['status'], 'rejected' if grant == 'absent' else 'applied')
                self.assertEqual([call[2] for call in calls[:6]], ['get_app_container'] * 6)
                if grant == 'absent':
                    self.assertEqual(len(calls), 6)

    def test_matching_early_binding_stops_lookups_but_cannot_launch_or_switch_appearance(self):
        for nonce in (NONCE, 'stale'):
            with self.subTest(nonce=nonce), tempfile.TemporaryDirectory() as directory:
                result, calls, acks, receipt = self.run_protocol(Path(directory), binding_nonce=nonce)
                self.assertEqual(result, 0)
                self.assertEqual(bool(receipt['discovery'].get('boundBeforeLaunch')), nonce == NONCE)
                self.assertEqual(sum(call[2] == 'get_app_container' for call in calls) == 1, nonce == NONCE)
                self.assertEqual([ack['action'] for ack, _ in acks], ['launch_safari', 'dark'])
                self.assertGreaterEqual(acks[0][1], 104)
                self.assertEqual(sum(call[2] == 'launch' for call in calls), 1)
                self.assertEqual(sum(call[2] == 'ui' for call in calls), 2)

    def test_launch_then_dark_preserve_guards_and_stop_continuous_ipc_after_binding(self):
        with tempfile.TemporaryDirectory() as directory:
            result, calls, acknowledgements, receipt = self.run_protocol(Path(directory), wait_after_launch=True)
            self.assertEqual(result, 0)
            self.assertEqual([ack['action'] for ack, _ in acknowledgements], ['launch_safari', 'dark'])
            self.assertEqual([ack['requestID'] for ack, _ in acknowledgements], [REQUEST, SIMULATOR])
            self.assertTrue(all(ack['nonce'] == NONCE and ack['simulatorUDID'] == SIMULATOR for ack, _ in acknowledgements))
            self.assertEqual(sum(call[2] == 'get_app_container' for call in calls), 1)
            self.assertEqual(sum(call[2] == 'launch' for call in calls), 1)
            self.assertEqual(receipt['actions']['launch_safari']['launch']['processID'], 321)
            self.assertTrue(receipt['discovery']['activeBinding'])

    def test_launch_rejects_wrong_uid_action_id_and_dark_before_launch_without_executing_them(self):
        cases = [{'simulatorUDID': 'wrong'}, {'action': 'arbitrary-command'}, {'requestID': '-' * 36}, {'action': 'dark'}]
        for mutation in cases:
            with self.subTest(mutation=mutation), tempfile.TemporaryDirectory() as directory:
                result, calls, acknowledgements, _ = self.run_protocol(Path(directory), first_mutation=mutation)
                self.assertEqual(result, 1)
                self.assertEqual(len(calls), 1)
                self.assertEqual(acknowledgements[0][0]['status'], 'rejected')

    def test_stale_nonce_waits_for_fresh_request_and_pathloss_resolves_new_generation(self):
        for options in ({'first_mutation': {'nonce': 'stale'}}, {'replace': True}):
            with self.subTest(options=options), tempfile.TemporaryDirectory() as directory:
                result, calls, acknowledgements, receipt = self.run_protocol(Path(directory), **options)
                self.assertEqual(result, 0)
                self.assertEqual(len(acknowledgements), 2)
                self.assertEqual(receipt['discovery']['generations'], 2 if options.get('replace') else 1)
                self.assertEqual(sum(call[2] == 'get_app_container' for call in calls), 2 if options.get('replace') else 1)
                if options.get('replace'):
                    documents = Path(directory) / SIMULATOR / 'Documents'
                    self.assertEqual(json.loads((documents / (safari.APPEARANCE_PREFIX + 'request.json')).read_text())['requestID'], SIMULATOR)

    def test_launch_ack_is_bounded_with_pid_and_diagnostics_for_cli_failures(self):
        for options in ({'launch_timeout': True}, {'launch_exit': 70}, {'launch_stdout': b'no PID'},
                        {'launch_stdout': b'com.apple.mobilesafari: 1\ncom.apple.mobilesafari: 2'}):
            with self.subTest(options=options), tempfile.TemporaryDirectory() as directory:
                result, calls, acknowledgements, _ = self.run_protocol(Path(directory), **options)
                self.assertEqual(result, 1)
                self.assertEqual(len(acknowledgements), 1)
                self.assertEqual(acknowledgements[0][0]['status'], 'failed')
                self.assertFalse(any(call[2] == 'ui' for call in calls))
                self.assertNotIn('sentinel-private', (Path(directory) / 'safari-appearance-coordinator.json').read_text())
        with tempfile.TemporaryDirectory() as directory:
            result, _, acknowledgements, receipt = self.run_protocol(Path(directory), stopped=True, clocked=True)
            self.assertEqual(result, 0)
            self.assertEqual(acknowledgements[0][1] - 100, 28)
            self.assertLess(acknowledgements[0][1] - 100, 30)
            self.assertEqual(receipt['status'], 'stopped')
            self.assertEqual(receipt['actions']['launch_safari']['status'], 'applied')

    def test_dark_ack_still_requires_actual_readback_after_launch(self):
        for options, expected in (({'setter_timeout': True}, 0), ({'dark_mode': 'light'}, 1),
                                  ({'setter_timeout': True, 'dark_mode': 'light'}, 1),
                                  ({'dark_mode': 'unknown'}, 1), ({'dark_exit': 7}, 1)):
            with self.subTest(options=options), tempfile.TemporaryDirectory() as directory:
                result, _, acknowledgements, _ = self.run_protocol(Path(directory), **options)
                self.assertEqual(result, expected)
                self.assertEqual(acknowledgements[-1][0]['action'], 'dark')
                self.assertEqual(acknowledgements[-1][0]['status'], 'applied' if expected == 0 else 'failed')
        for replaced in (False, True):
            with self.subTest(replaced=replaced), tempfile.TemporaryDirectory() as directory:
                result, calls, acknowledgements, _ = self.run_protocol(
                    Path(directory), replace=replaced, clocked=True)
                self.assertEqual(result, 0)
                elapsed = acknowledgements[1][1] - acknowledgements[0][1]
                self.assertEqual(elapsed, 14)
                self.assertLess(elapsed, 15)
                self.assertEqual(acknowledgements[1][0]['lookupElapsedMs'], 3000 if replaced else 0)
                self.assertEqual(sum(call[2] == 'launch' for call in calls), 1)

    def test_dark_readback_uses_unused_lookup_time_in_an_already_bound_container(self):
        for setter, reader, outcome in ((7, 5, 0), (8, 6, 0), (8, 7, 1)):
            with self.subTest(setter=setter, reader=reader), tempfile.TemporaryDirectory() as directory:
                result, calls, acks, _ = self.run_protocol(
                    Path(directory), clocked=True, set_seconds=setter, read_seconds=reader)
                self.assertEqual(result, outcome)
                self.assertEqual(sum(call[2] == 'get_app_container' for call in calls), 1)
                self.assertEqual(acks[-1][0]['lookupElapsedMs'], 0)
                self.assertEqual(acks[-1][0]['elapsedMs'], min(14, setter + reader) * 1000)
                self.assertEqual(acks[-1][0]['readback']['timedOut'], bool(outcome))
                self.assertEqual(acks[-1][0]['status'], 'failed' if outcome else 'applied')
                self.assertLess(acks[-1][1] - acks[0][1], 15)

    def test_dark_readback_can_use_only_the_time_saved_by_the_setter(self):
        for setter, reader, outcome in ((2, 8, 0), (6, 5, 0), (6, 6, 1), (8, 4, 1)):
            with self.subTest(setter=setter, reader=reader), tempfile.TemporaryDirectory() as directory:
                result, _, acks, _ = self.run_protocol(
                    Path(directory), replace=True, clocked=True, set_seconds=setter, read_seconds=reader)
                self.assertEqual(result, outcome)
                ack = acks[-1][0]
                self.assertEqual(ack['setElapsedMs'], setter * 1000)
                self.assertEqual(ack['elapsedMs'], min(11, setter + reader) * 1000)
                self.assertEqual(ack['readback']['timedOut'], bool(outcome))
                self.assertEqual(ack['status'], 'failed' if outcome else 'applied')
                self.assertLess(acks[-1][1] - acks[0][1], 15)

    def test_restore_skips_setter_when_already_original_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            self.appearance_session(output)
            calls = []
            def run(args, *, capture_output, timeout):
                calls.append(args)
                self.assertLessEqual(timeout, 8)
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
                    self.assertLessEqual(timeout, 8)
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

    def test_restore_uses_eight_second_calls_inside_aggregate_thirty_second_budget(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            self.appearance_session(output)
            clock, calls = [100.0], []
            def run(args, *, capture_output, timeout):
                calls.append(args)
                self.assertEqual(timeout, 8)
                clock[0] += 8
                if len(calls) < 3:
                    raise subprocess.TimeoutExpired(args, timeout)
                return subprocess.CompletedProcess(args, 0, b'dark', b'')
            with patch.object(safari.subprocess, 'run', side_effect=run), \
                    patch.object(safari.time, 'monotonic', side_effect=lambda: clock[0]):
                self.assertEqual(safari.restore(SIMULATOR, output), 0)
            self.assertEqual(clock[0] - 100, 24)
            self.assertLessEqual(clock[0] - 100, 30)
            evidence = json.loads((output / 'safari-appearance-restore.json').read_text())
            self.assertTrue(evidence['initialReadback']['timedOut'])
            self.assertTrue(evidence['set']['timedOut'])
            self.assertEqual(evidence['status'], 'restored')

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
