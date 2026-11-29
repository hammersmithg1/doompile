"""Watch-only dispatch must not build or release the other application targets."""
import importlib.util
from pathlib import Path
import re
import json
import plistlib
import tempfile
import uuid
from unittest.mock import patch
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('watch_preview', ROOT / '.agents/ci/watch_preview.py')
preview = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(preview)


class WatchWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.source = (ROOT / '.github/workflows/web.yml').read_text()
        self.jobs = dict(re.findall(r'^  ([a-z-]+):\n(.*?)(?=^  [a-z-]+:|\Z)', self.source.split('jobs:\n', 1)[1], re.S | re.M))

    def condition(self, job, *, watch_only=False, event='workflow_dispatch', draft=False):
        expression = re.search(r'^    if: (.+)$', self.jobs[job], re.M)[1]
        expression = expression.removeprefix('${{ ').removesuffix(' }}').replace('&&', ' and ').replace('||', ' or ')
        expression = re.sub(r'!(?!=)', 'not ', expression)
        context = {'inputs': SimpleNamespace(watch_only=watch_only),
                   'github': SimpleNamespace(event_name=event, ref='refs/heads/main', event=SimpleNamespace(pull_request=SimpleNamespace(draft=draft))),
                   'vars': SimpleNamespace(DOOMPILE_TESTFLIGHT_AUTO_UPLOAD='true', DOOMPILE_MACOS_RELEASE_ENABLED='true', DOOMPILE_DEPLOY_ENABLED='true')}
        return bool(eval(expression, {'__builtins__': {}}, context))

    def test_watch_only_dispatch_skips_heavy_jobs_but_runs_watch(self):
        self.assertRegex(self.source, r'watch_only:\n(?:.*\n){0,4}        default: false')
        for name in ('check', 'ui', 'ios', 'macos'):
            self.assertFalse(self.condition(name, watch_only=True), name)
            self.assertTrue(self.condition(name, watch_only=False), name)
        self.assertTrue(self.condition('watch', watch_only=True))
        self.assertIn('uses: ./.github/workflows/watch.yml', self.jobs['watch'])

    def test_normal_candidate_and_draft_gates_are_preserved(self):
        for name in ('check', 'ui', 'ios', 'macos', 'watch'):
            self.assertTrue(self.condition(name, event='push'), name)
            self.assertTrue(self.condition(name, event='pull_request'), name)
            self.assertFalse(self.condition(name, event='pull_request', draft=True), name)

    def test_watch_only_cannot_release_or_deliver_unvalidated_app(self):
        for name in ('release-ios', 'release-macos', 'delivery-web'):
            needs = re.search(r'^    needs: \[([^]]+)\]$', self.jobs[name], re.M)
            self.assertIsNotNone(needs)
            self.assertEqual({value.strip() for value in needs[1].split(',')}, {'check', 'ui', 'ios', 'macos', 'watch'})
            self.assertNotIn('always()', self.jobs[name])
        self.assertFalse(self.condition('release-ios', watch_only=True))
        self.assertFalse(self.condition('release-macos', watch_only=True))
        # Delivery also requires successful non-Watch needs, all skipped above.
        self.assertTrue(all(not self.condition(name, watch_only=True) for name in ('check', 'ui', 'ios', 'macos')))

    def test_watch_validation_compiles_device_only_transport_without_signing(self):
        source = (ROOT / '.github/workflows/watch.yml').read_text()
        self.assertIn("-destination 'generic/platform=watchOS'", source)
        self.assertIn('-sdk watchos', source)
        self.assertIn('CODE_SIGNING_ALLOWED=NO build', source)
        self.assertLess(source.index('Compile physical Watch variants'), source.index('Test the real Watch recording interface'))
        self.assertNotIn('apps/native/prepare.py', source)
        self.assertNotIn('pod install', source)
        self.assertIn('${{ runner.temp }}/Watch-Driver-Help.txt', source)
        self.assertIn('${{ runner.temp }}/Watch-Context-Proof', source)

    def test_watch_simulator_selection_uses_only_available_watch_runtimes(self):
        payload = {'runtimes': [
            {'identifier': 'old', 'name': 'watchOS 10.5', 'version': '10.5', 'isAvailable': True},
            {'identifier': 'new', 'name': 'watchOS 26.2', 'version': '26.2', 'isAvailable': True},
            {'identifier': 'missing', 'name': 'watchOS 27', 'version': '27.0', 'isAvailable': False},
        ], 'devices': {
            'old': [{'udid': 'old-watch', 'name': 'Apple Watch Series 8', 'isAvailable': True}],
            'new': [{'udid': 'new-watch', 'name': 'Apple Watch Ultra 3', 'isAvailable': True}, {'udid': 'phone', 'name': 'iPhone', 'isAvailable': True}],
            'missing': [{'udid': 'unavailable', 'name': 'Apple Watch', 'isAvailable': True}],
        }}
        self.assertEqual(preview.select_watch(payload), 'new-watch')
        with self.assertRaisesRegex(ValueError, 'No available Apple Watch'):
            preview.select_watch({'runtimes': [], 'devices': {}})


class WatchPreviewDriverTests(unittest.TestCase):
    def test_owned_device_template_comes_from_installed_runtime_and_device_type(self):
        payload = {'runtimes': [{'identifier': 'runtime', 'name': 'watchOS 26.2', 'version': '26.2', 'isAvailable': True}],
                   'devices': {'runtime': [{'udid': 'template', 'name': 'Apple Watch Ultra 3', 'isAvailable': True,
                                             'deviceTypeIdentifier': 'watch-type'}]},
                   'devicetypes': [{'identifier': 'watch-type'}]}
        self.assertEqual(preview.watch_template(payload), ('watch-type', 'runtime'))
        payload['devicetypes'] = []
        with self.assertRaisesRegex(ValueError, 'installed device type'):
            preview.watch_template(payload)

    def test_built_runner_identity_and_owned_simulator_environment(self):
        device, scope, owner = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as directory:
            products = Path(directory)
            host = products / 'Debug-watchsimulator/WatchUITests-Runner.app'; host.mkdir(parents=True)
            app = products / 'Debug-watchsimulator/DoompileWatch.app'; app.mkdir()
            runner_id = 'app.doompile.watchkitapp.uitests.xctrunner'
            (host / 'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': runner_id}))
            (app / 'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': preview.APP_BUNDLE}))
            source = products / 'DoompileWatch.xctestrun'
            source.write_bytes(plistlib.dumps({'WatchUITests': {
                'TestBundlePath': '__TESTHOST__/PlugIns/WatchUITests.xctest',
                'TestHostPath': '__TESTROOT__/Debug-watchsimulator/WatchUITests-Runner.app',
                'UITargetAppPath': '__TESTROOT__/Debug-watchsimulator/DoompileWatch.app',
                'TestingEnvironmentVariables': {'EXISTING': 'preserved'},
            }}))
            result, actual_id, actual_app = preview.prepare_xctestrun(products, device, scope, owner)
            self.assertEqual(actual_id, runner_id); self.assertEqual(actual_app, app)
            environment = plistlib.loads(result.read_bytes())['WatchUITests']['TestingEnvironmentVariables']
            self.assertEqual(environment, {'EXISTING': 'preserved', 'DOOMPILE_WATCH_REVIEW_OWNED_DEVICE': device,
                                           'DOOMPILE_WATCH_CONTEXT_SCOPE': scope, 'DOOMPILE_WATCH_CONTEXT_OWNER': owner})

    def test_built_and_installed_metadata_come_from_actual_bundle_info(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory)
            types = [{'CFBundleURLName': preview.APP_BUNDLE, 'CFBundleTypeRole': 'Editor', 'CFBundleURLSchemes': ['doompile-watch']}]
            (app / 'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': preview.APP_BUNDLE, 'CFBundleURLTypes': types}))
            self.assertEqual(preview.app_url_types(app), types)
            (app / 'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': 'foreign', 'CFBundleURLTypes': types}))
            with self.assertRaisesRegex(ValueError, 'metadata identity'):
                preview.app_url_types(app)

    def test_preflight_retains_actual_help_before_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            def help_result(*arguments, **kwargs):
                return SimpleNamespace(returncode=0, stdout='Usage: simctl ' + arguments[1] + ' <device>', stderr='')
            with patch.object(preview, 'simctl', side_effect=help_result) as command, patch.object(preview.subprocess, 'run', return_value=SimpleNamespace(stdout='TestingEnvironmentVariables', returncode=0)), patch.object(preview, 'sdk_system_api', return_value={'systemURLAPI': 'XCUIDevice.shared.system.open(URL)'}):
                proof = preview.verify_host_help(Path(directory))
            self.assertTrue(proof['verifiedBeforeDeviceMutation'])
            self.assertTrue(proof['xctestrunManualVerified'])
            self.assertTrue(all(call.args[0] == 'help' for call in command.call_args_list))
            with patch.object(preview, 'simctl', return_value=SimpleNamespace(stdout='actual malformed SDK help', stderr='')):
                with self.assertRaisesRegex(ValueError, 'Missing installed simctl help'):
                    preview.verify_host_help(Path(directory))
            self.assertIn('actual malformed SDK help', (Path(directory) / 'Watch-Driver-Help.txt').read_text())

    def test_actual_sdk_declarations_and_version_are_retained(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            platform = root / 'WatchSimulator.platform'; sdk = root / 'WatchSimulator.sdk'
            headers = platform / 'Developer/Library/Frameworks/XCUIAutomation.framework/Headers'; headers.mkdir(parents=True)
            (headers / 'XCUISystem.h').write_text('XCT_SWIFT_UI_ACTOR\n@interface XCUISystem : NSObject\n- (void)openURL:(NSURL *)url;\n')
            (headers / 'XCUIDevice.h').write_text('@property (readonly) XCUISystem *system;\n')
            def selected(command, **kwargs):
                return SimpleNamespace(stdout={'--show-sdk-path': str(sdk), '--show-sdk-platform-path': str(platform), '--show-sdk-version': '26.2'}[command[-1]])
            with patch.object(preview.subprocess, 'run', side_effect=selected):
                proof = preview.sdk_system_api(root)
            self.assertEqual(proof['watchSimulatorSDK'], '26.2')
            self.assertEqual(proof['systemURLAPI'], 'XCUIDevice.shared.system.open(URL)')
            self.assertEqual(len(proof['installedHeaderDeclarations']), 2)
            self.assertIn('openURL:', (root / 'Watch-Driver-Help.txt').read_text())
            self.assertIn('SWIFT_UI_ACTOR', json.dumps(proof))

    def test_failed_build_deletes_only_created_device_even_if_shutdown_times_out(self):
        device = str(uuid.uuid4())
        payload = {'runtimes': [{'identifier': 'runtime', 'name': 'watchOS 26.2', 'version': '26.2', 'isAvailable': True}],
                   'devices': {'runtime': [{'udid': 'borrowed-watch', 'name': 'Apple Watch Ultra 3', 'isAvailable': True,
                                             'deviceTypeIdentifier': 'watch-type'}]}, 'devicetypes': [{'identifier': 'watch-type'}]}
        with tempfile.TemporaryDirectory() as directory:
            def simulate(*arguments, **kwargs):
                if arguments[0] == 'list':
                    return SimpleNamespace(returncode=0, stdout=json.dumps(payload))
                if arguments[0] == 'create':
                    return SimpleNamespace(returncode=0, stdout=device)
                if arguments[0] == 'shutdown':
                    raise preview.subprocess.TimeoutExpired('simctl shutdown', 20)
                return SimpleNamespace(returncode=0, stdout='')
            with patch.dict(preview.os.environ, {'RUNNER_TEMP': directory}), patch.object(preview, 'verify_host_help', return_value={}), patch.object(preview, 'simctl', side_effect=simulate) as command, patch.object(preview.subprocess, 'run', return_value=SimpleNamespace(returncode=1)):
                self.assertEqual(preview.main(), 1)
            mutations = [call.args for call in command.call_args_list if call.args[0] in ('boot', 'shutdown', 'delete')]
            self.assertEqual(mutations, [('boot', device), ('shutdown', device), ('delete', device)])
            evidence = json.loads((Path(directory) / 'Watch-Recording.json').read_text())
            self.assertTrue(evidence['ownedSimulatorDeleted'])
            self.assertEqual(evidence['result'], 'failed')

    def test_all_three_cases_must_pass_without_skips_or_expected_failures(self):
        complete = {'passedTests': 3, 'totalTestCount': 3, 'failedTests': 0, 'skippedTests': 0, 'expectedFailures': 0}
        self.assertTrue(preview.complete_watch_summary(complete))
        for change in [{'passedTests': 2}, {'totalTestCount': 2}, {'failedTests': 1}, {'skippedTests': 1}, {'expectedFailures': 1}]:
            self.assertFalse(preview.complete_watch_summary({**complete, **change}))

    def context_fixture(self, root, *, assigned=True, retroactive=False):
        scope, owner = str(uuid.uuid4()), str(uuid.uuid4())
        container = root / 'app-data'; container.mkdir()
        folder = container / 'Library/Application Support' / ('DoompileRecordings-Review-' + scope)
        folder.mkdir(parents=True)
        for index in range(2):
            identifier = str(uuid.uuid4())
            record = {'id': identifier, 'status': 'ready', 'playable': True, 'durationMs': 2500,
                      'startedAt': '2026-11-29T22:00:0' + str(index) + '.000Z', 'bytes': 8}
            if (index == 0 and retroactive) or (index == 1 and assigned):
                record.update(userId=owner, apiOrigin='https://watch-review.invalid')
            (folder / (identifier + '.json')).write_text(json.dumps(record))
            # Synthetic infrastructure-unit bytes only; actual Watch UI cases
            # require native AVAudioRecorder and AVAudioPlayer AAC validation.
            (folder / (identifier + '.m4a')).write_bytes(b'unitdata')
        return container, folder, scope, owner

    def test_context_journals_prove_real_owner_transition_and_preserve_own_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            container, folder, scope, owner = self.context_fixture(root)
            proof = preview.context_journal_proof(container, scope, owner, root)
            self.assertTrue(proof['verified'])
            self.assertEqual(len(proof['journals']), 2); self.assertEqual(len(proof['files']), 4)
            self.assertEqual(len(list((root / 'Watch-Context-Proof').iterdir())), 4)
            self.assertEqual(len(list(folder.iterdir())), 4)

    def test_ignored_context_and_retroactive_claim_are_failures_with_retained_evidence(self):
        for assigned, retroactive, expected in [(False, False, 'did not apply'), (True, True, 'retroactively claimed')]:
            with self.subTest(assigned=assigned, retroactive=retroactive), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                container, _, scope, owner = self.context_fixture(root, assigned=assigned, retroactive=retroactive)
                proof = preview.context_journal_proof(container, scope, owner, root)
                self.assertFalse(proof['verified']); self.assertIn(expected, proof['error'])
                self.assertEqual(len(list((root / 'Watch-Context-Proof').iterdir())), 4)

    def test_context_proof_rejects_unfinalized_or_short_audio_and_invalid_scope(self):
        for change in [{'status': 'recording'}, {'durationMs': 1999}, {'playable': False}, {'startedAt': None}]:
            with self.subTest(change=change), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                container, folder, scope, owner = self.context_fixture(root)
                path = next(folder.glob('*.json'))
                path.write_text(json.dumps({**json.loads(path.read_text()), **change}))
                self.assertFalse(preview.context_journal_proof(container, scope, owner, root)['verified'])
                with self.assertRaisesRegex(ValueError, 'Invalid owned context'):
                    preview.context_journal_proof(container, '../foreign', owner, root)

    def test_system_url_cases_preserve_independent_manual_file_and_owned_cold_scope(self):
        source = (ROOT / 'apps/watch/WatchUITests.swift').read_text()
        self.assertNotIn('app.open(', source)
        self.assertNotIn('XCTSkip', source)
        self.assertIn('@MainActor private func openSystemURL', source)
        self.assertIn('XCUIDevice.shared.system.open(url)', source)
        self.assertIn('executionTimeAllowance = 90', source)
        self.assertNotIn('app.tap()', source)
        self.assertIn('neutralHeader.tap()', source)
        self.assertEqual(len(re.findall(r'func test\w+\(', source)), 3)
        manual = source.split('func testManualRecordAndFinish()', 1)[1].split('func testAccountContextPreservesRecording()', 1)[0]
        self.assertNotIn('openSystemURL(', manual)
        self.assertIn('finish.tap()', manual); self.assertIn('assertSavedCapture(app)', manual)
        self.assertIn('app.terminate(); app.launch()', manual)
        cold = source.split('func testRecordingLaunchControl()', 1)[1]
        self.assertIn('app.launchArguments = []; app.launchEnvironment = [:]', cold)
        self.assertLess(cold.index('openSystemURL('), cold.index('app.launch()'))
        self.assertNotIn('cleanup(app)', cold)
        context = source.split('func testAccountContextPreservesRecording()', 1)[1].split('func testRecordingLaunchControl()', 1)[0]
        self.assertIn('application(scope: scope)', context)
        self.assertIn('assertSavedCapture(app, count: 2)', context)
        self.assertNotIn('cleanup(app)', context)
        host = (ROOT / '.agents/ci/watch_preview.py').read_text()
        self.assertNotIn('class URLDriver', host)
        self.assertNotIn('IPC_FOLDER', host)
        self.assertNotIn("simctl('openurl'", host)
        self.assertIn("simctl('delete', device, check=False, timeout=20)", host)
        self.assertNotIn("simctl('delete', 'all'", host)


if __name__ == '__main__':
    unittest.main()
