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


class WatchHostDriverTests(unittest.TestCase):
    def setUp(self):
        self.device = str(uuid.uuid4())
        self.nonce = str(uuid.uuid4())
        self.driver = preview.URLDriver(self.device, 'app.doompile.watchkitapp.uitests.xctrunner', self.nonce)

    def request(self, action='record', **extra):
        return {'schema': 1, 'nonce': self.nonce, 'requestID': str(uuid.uuid4()), 'action': action, **extra}

    def test_actions_construct_allowlisted_urls_and_duplicate_ack_is_cached(self):
        request = self.request()
        owner = str(uuid.uuid4())
        with patch.object(preview, 'simctl', return_value=SimpleNamespace(returncode=0)) as command:
            first = self.driver.handle(request)
            self.assertEqual(self.driver.handle(request), first)
            command.assert_called_once_with('openurl', self.device, 'doompile-watch://record', check=False, timeout=10)
            self.driver.handle(self.request('review-account', owner=owner))
            self.assertEqual(command.call_args.args, ('openurl', self.device, 'doompile-watch://review-account?owner=' + owner))
        self.assertEqual(self.driver.actions, ['record', 'review-account'])
        self.assertTrue(first['ok'])
        with self.assertRaisesRegex(ValueError, 'already delivered'):
            self.driver.handle(self.request())

    def test_rejects_foreign_nonce_arbitrary_actions_fields_and_reused_identity(self):
        for request in [self.request(nonce=str(uuid.uuid4())), self.request('https://example.com'),
                        self.request(device=str(uuid.uuid4())), self.request('review-account', owner='../owner'),
                        self.request(owner=str(uuid.uuid4())), self.request(schema=True), self.request(requestID='bad')]:
            with self.subTest(request=request), patch.object(preview, 'simctl') as command:
                with self.assertRaises(ValueError):
                    self.driver.handle(request)
                command.assert_not_called()
        request = self.request()
        with patch.object(preview, 'simctl', return_value=SimpleNamespace(returncode=0)):
            self.driver.handle(request)
        with self.assertRaisesRegex(ValueError, 'different content'):
            self.driver.handle({**request, 'action': 'review-account', 'owner': str(uuid.uuid4())})

    def test_failed_url_has_failed_ack_and_is_not_reissued(self):
        request = self.request()
        with patch.object(preview, 'simctl', return_value=SimpleNamespace(returncode=3, stdout='x' * 5000, stderr='Actual LS diagnostic')) as command:
            response = self.driver.handle(request)
            self.assertFalse(response['ok'])
            self.assertEqual(self.driver.handle(request), response)
            self.assertEqual(command.call_count, 1)
        self.assertEqual(self.driver.actions, [])
        self.assertEqual(len(self.driver.attempts), 1)
        self.assertEqual(len(self.driver.attempts[0]['stdout']), 4096)
        self.assertEqual(self.driver.attempts[0]['stderr'], 'Actual LS diagnostic')
        self.assertIn('Actual LS diagnostic', response['error'])

    def test_openurl_timeout_keeps_bounded_output_and_failed_ack(self):
        request = self.request()
        error = preview.subprocess.TimeoutExpired('simctl openurl', 10, output=b'partial', stderr=b'failure' * 1000)
        with patch.object(preview, 'simctl', side_effect=error) as command:
            response = self.driver.handle(request)
            self.assertEqual(self.driver.handle(request), response)
            self.assertEqual(command.call_count, 1)
        self.assertFalse(response['ok'])
        self.assertIn('timed out', response['error'])
        self.assertTrue(self.driver.attempts[0]['timedOut'])
        self.assertEqual(self.driver.attempts[0]['stdout'], 'partial')
        self.assertEqual(len(self.driver.attempts[0]['stderr']), 4096)

    def test_built_and_installed_metadata_come_from_actual_bundle_info(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory)
            types = [{'CFBundleURLName': preview.APP_BUNDLE, 'CFBundleTypeRole': 'Editor', 'CFBundleURLSchemes': ['doompile-watch']}]
            (app / 'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': preview.APP_BUNDLE, 'CFBundleURLTypes': types}))
            self.assertEqual(preview.app_url_types(app), types)
            (app / 'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': 'foreign', 'CFBundleURLTypes': types}))
            with self.assertRaisesRegex(ValueError, 'metadata identity'):
                preview.app_url_types(app)

    def test_atomic_runner_files_preserve_request_identity_and_refuse_symlinks(self):
        with tempfile.TemporaryDirectory() as directory:
            self.driver.folder = Path(directory)
            request = self.request()
            request_path = Path(directory) / ('request-' + request['requestID'] + '.json')
            request_path.write_text(json.dumps(request))
            with patch.object(preview, 'simctl', return_value=SimpleNamespace(returncode=0)) as command:
                self.driver.poll(); self.driver.poll()
                self.assertEqual(command.call_count, 1)
            response = json.loads((Path(directory) / ('response-' + request['requestID'] + '.json')).read_text())
            self.assertEqual(response['requestID'], request['requestID'])
            self.assertTrue(response['ok'])
            request_path.unlink(); request_path.symlink_to(Path(directory) / 'outside')
            with self.assertRaisesRegex(ValueError, 'Invalid Watch host request'):
                self.driver.poll()

    def test_request_filename_must_match_payload_and_size_is_bounded(self):
        with tempfile.TemporaryDirectory() as directory:
            self.driver.folder = Path(directory)
            request = self.request()
            request_path = Path(directory) / ('request-' + str(uuid.uuid4()) + '.json')
            request_path.write_text(json.dumps(request))
            with self.assertRaisesRegex(ValueError, 'identity differ'):
                self.driver.poll()
            request_path.write_text('x' * 4097)
            with self.assertRaisesRegex(ValueError, 'Invalid Watch host request'):
                self.driver.poll()

    def test_built_runner_identity_and_explicit_runner_environment(self):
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
            result, actual_id, actual_app = preview.prepare_xctestrun(products, self.nonce, self.device)
            self.assertEqual(actual_id, runner_id); self.assertEqual(actual_app, app)
            environment = plistlib.loads(result.read_bytes())['WatchUITests']['TestingEnvironmentVariables']
            self.assertEqual(environment, {'EXISTING': 'preserved', 'DOOMPILE_WATCH_DRIVER_NONCE': self.nonce,
                                           'DOOMPILE_WATCH_DRIVER_DEVICE': self.device})

    def test_owned_device_template_comes_from_installed_runtime_and_device_type(self):
        payload = {'runtimes': [{'identifier': 'runtime', 'name': 'watchOS 26.2', 'version': '26.2', 'isAvailable': True}],
                   'devices': {'runtime': [{'udid': 'template', 'name': 'Apple Watch Ultra 3', 'isAvailable': True,
                                             'deviceTypeIdentifier': 'watch-type'}]},
                   'devicetypes': [{'identifier': 'watch-type'}]}
        self.assertEqual(preview.watch_template(payload), ('watch-type', 'runtime'))
        payload['devicetypes'] = []
        with self.assertRaisesRegex(ValueError, 'installed device type'):
            preview.watch_template(payload)

    def test_preflight_uses_installed_command_and_runner_environment_help(self):
        with tempfile.TemporaryDirectory() as directory:
            def help_result(*arguments, **kwargs):
                return SimpleNamespace(returncode=0, stdout='Usage: simctl ' + arguments[1] + ' <device> <URL>', stderr='')
            with patch.object(preview, 'simctl', side_effect=help_result) as command, patch.object(preview.subprocess, 'run', return_value=SimpleNamespace(stdout='TestingEnvironmentVariables', returncode=0)):
                proof = preview.verify_host_help(Path(directory))
            self.assertTrue(proof['verifiedBeforeDeviceMutation'])
            self.assertTrue(proof['xctestrunManualVerified'])
            self.assertTrue(all(call.args[0] == 'help' for call in command.call_args_list))
            self.assertIn('openurl <device> <URL>', proof['openurlHelp'])
            def invalid_openurl(*arguments, **kwargs):
                return SimpleNamespace(stdout='Usage: simctl ' + arguments[1] + ' <wrong>', stderr='')
            with patch.object(preview, 'simctl', side_effect=invalid_openurl):
                with self.assertRaisesRegex(ValueError, 'Unexpected installed simctl openurl contract'):
                    preview.verify_host_help(Path(directory))
            self.assertIn('Usage: simctl openurl <wrong>', (Path(directory) / 'Watch-Driver-Help.txt').read_text())

    def test_failed_build_deletes_only_created_device_even_if_shutdown_times_out(self):
        payload = {'runtimes': [{'identifier': 'runtime', 'name': 'watchOS 26.2', 'version': '26.2', 'isAvailable': True}],
                   'devices': {'runtime': [{'udid': 'borrowed-watch', 'name': 'Apple Watch Ultra 3', 'isAvailable': True,
                                             'deviceTypeIdentifier': 'watch-type'}]}, 'devicetypes': [{'identifier': 'watch-type'}]}
        with tempfile.TemporaryDirectory() as directory:
            def simulate(*arguments, **kwargs):
                if arguments[0] == 'list':
                    return SimpleNamespace(returncode=0, stdout=json.dumps(payload))
                if arguments[0] == 'create':
                    return SimpleNamespace(returncode=0, stdout=self.device)
                if arguments[0] == 'shutdown':
                    raise preview.subprocess.TimeoutExpired('simctl shutdown', 20)
                return SimpleNamespace(returncode=0, stdout='')
            with patch.dict(preview.os.environ, {'RUNNER_TEMP': directory}), patch.object(preview, 'verify_host_help', return_value={}), patch.object(preview, 'simctl', side_effect=simulate) as command, patch.object(preview.subprocess, 'run', return_value=SimpleNamespace(returncode=1)):
                self.assertEqual(preview.main(), 1)
            mutations = [call.args for call in command.call_args_list if call.args[0] in ('boot', 'shutdown', 'delete')]
            self.assertEqual(mutations, [('boot', self.device), ('shutdown', self.device), ('delete', self.device)])
            evidence = json.loads((Path(directory) / 'Watch-Recording.json').read_text())
            self.assertTrue(evidence['ownedSimulatorDeleted'])
            self.assertEqual(evidence['result'], 'failed')

    def test_no_xctest_url_launch_or_cold_review_environment_and_exact_cleanup(self):
        source = (ROOT / 'apps/watch/WatchUITests.swift').read_text()
        self.assertNotIn('app.open(', source)
        cold = source.split('func testRecordingLaunchControl()', 1)[1].split('func testRecordAndFinish()', 1)[0]
        self.assertIn('app.launchArguments = []; app.launchEnvironment = [:]', cold)
        self.assertLess(cold.index('openFromSimulatorHost("record")'), cold.index('app.launch()'))
        self.assertNotIn('cleanup(app)', cold)
        live = source.split('func testRecordAndFinish()', 1)[1]
        self.assertIn('openFromSimulatorHost("review-account"', live)
        host = (ROOT / '.agents/ci/watch_preview.py').read_text()
        self.assertIn("simctl('delete', device, check=False, timeout=20)", host)
        self.assertNotIn("simctl('delete', 'all'", host)
        self.assertNotIn("simctl('shutdown', 'all'", host)


if __name__ == '__main__':
    unittest.main()
