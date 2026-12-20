"""Watch-only dispatch must not build or release the other application targets."""
import importlib.util
import hashlib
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

    def condition(self, job, *, watch_only=False, event='workflow_dispatch', draft=False, message='', ref='refs/heads/main'):
        expression = re.search(r'^    if: (.+)$', self.jobs[job], re.M)[1]
        expression = expression.removeprefix('${{ ').removesuffix(' }}').replace('&&', ' and ').replace('||', ' or ')
        expression = re.sub(r'!(?!=)', 'not ', expression)
        payload = SimpleNamespace(pull_request=SimpleNamespace(draft=draft))
        if event == 'push':
            payload.head_commit = SimpleNamespace(message=message)
        context = {'inputs': SimpleNamespace(watch_only=watch_only),
                   'startsWith': lambda value, prefix: value.lower().startswith(prefix.lower()),
                   'github': SimpleNamespace(event_name=event, ref=ref, event=payload),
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

    def test_testflight_only_push_keeps_all_checks_and_scopes_delivery(self):
        limited = dict(event='push', message='[testflight-only] Review Daily\n\nDetails')
        for job in ('check', 'ui', 'ios', 'macos', 'watch', 'release-ios'):
            self.assertTrue(self.condition(job, **limited), job)
        for job in ('release-macos', 'delivery-web'):
            self.assertFalse(self.condition(job, **limited), job)
        for job in ('release-ios', 'release-macos', 'delivery-web'):
            self.assertFalse(self.condition(job, ref='refs/heads/feature', **limited), job)
            self.assertFalse(self.condition(job, event='pull_request'), job)
            self.assertTrue(self.condition(job, event='push', message='Release Daily'), job)
            self.assertTrue(self.condition(job, event='push', message='Explain [testflight-only] in docs'), job)
        self.assertTrue(self.condition('delivery-web', event='workflow_dispatch'))

    def test_watch_validation_compiles_device_only_transport_without_signing(self):
        source = (ROOT / '.github/workflows/watch.yml').read_text()
        self.assertIn("-destination 'generic/platform=watchOS'", source)
        self.assertIn('-sdk watchos', source)
        self.assertIn('CODE_SIGNING_ALLOWED=NO build', source)
        self.assertLess(source.index('Compile physical Watch variants'), source.index('Test the real Watch recording interface'))
        self.assertNotIn('apps/native/prepare.py', source)
        self.assertNotIn('pod install', source)
        self.assertIn('${{ runner.temp }}/Watch-Driver-Help.txt', source)
        self.assertIn('${{ runner.temp }}/Watch-System-Inventory.json', source)
        self.assertIn('${{ runner.temp }}/Watch-System-Inventory.raw.txt', source)
        self.assertIn('${{ runner.temp }}/Watch-OCR', source)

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
        device, system_bundle, nonce = str(uuid.uuid4()), 'actual.inventory.Shell', str(uuid.uuid4())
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
            result, actual_id, actual_app = preview.prepare_xctestrun(products, device, system_bundle, nonce)
            self.assertEqual(actual_id, runner_id); self.assertEqual(actual_app, app)
            environment = plistlib.loads(result.read_bytes())['WatchUITests']['TestingEnvironmentVariables']
            self.assertEqual(environment, {'EXISTING': 'preserved', 'DOOMPILE_WATCH_REVIEW_OWNED_DEVICE': device,
                                           'DOOMPILE_WATCH_SYSTEM_BUNDLE': system_bundle, 'DOOMPILE_WATCH_OCR_NONCE': nonce})

    def test_built_and_installed_metadata_come_from_actual_bundle_info(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory)
            types = [{'CFBundleURLName': preview.APP_BUNDLE, 'CFBundleTypeRole': 'Editor', 'CFBundleURLSchemes': ['doompile-watch']}]
            (app / 'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': preview.APP_BUNDLE, 'CFBundleURLTypes': types}))
            self.assertEqual(preview.app_url_types(app), types)
            (app / 'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': 'foreign', 'CFBundleURLTypes': types}))
            with self.assertRaisesRegex(ValueError, 'metadata identity'):
                preview.app_url_types(app)

    def test_actual_bundle_privacy_requires_semantic_source_and_owned_defaults_reason(self):
        expected = plistlib.loads((ROOT / 'apps/watch/DoompileWatch/PrivacyInfo.xcprivacy').read_bytes())
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory)
            path = app / 'PrivacyInfo.xcprivacy'
            # Xcode may convert an XML source plist to a binary resource.
            path.write_bytes(plistlib.dumps(expected, fmt=plistlib.FMT_BINARY))
            proof = preview.app_privacy(app)
            self.assertTrue(proof['semanticMatchesSource'])
            self.assertEqual(proof['userDefaultsReasons'], ['CA92.1'])
            for invalid in [{}, {'NSPrivacyAccessedAPITypes': []}, {'NSPrivacyAccessedAPITypes': 'invalid'},
                            {'NSPrivacyAccessedAPITypes': [{'NSPrivacyAccessedAPIType': 'NSPrivacyAccessedAPICategoryUserDefaults',
                                                           'NSPrivacyAccessedAPITypeReasons': ['wrong-reason']}]}]:
                path.write_bytes(plistlib.dumps(invalid))
                with self.subTest(manifest=invalid), self.assertRaisesRegex(ValueError, 'CA92.1'):
                    preview.app_privacy(app)
            path.unlink()
            with self.assertRaises(FileNotFoundError): preview.app_privacy(app)

    def test_compiled_intent_metadata_proves_recording_action_and_rejects_actual_90626_description(self):
        action = {'identifier': 'StartMeetingRecordingIntent', 'openAppWhenRun': True,
                  'title': {'key': 'Записать встречу'},
                  'descriptionMetadata': {'descriptionText': {'key': 'Начать запись встречи микрофоном часов.'}}}
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory); path = app/'Metadata.appintents/extract.actionsdata'; path.parent.mkdir()
            def write(value):
                data = json.dumps({'actions': {'StartMeetingRecordingIntent': value}}, ensure_ascii=False).encode()
                path.write_bytes(data); return data
            data = write(action)
            proof = preview.app_intents_metadata(app)
            self.assertEqual(proof['fileSHA256'], hashlib.sha256(data).hexdigest())
            self.assertEqual(proof['description'], action['descriptionMetadata']['descriptionText']['key'])
            self.assertTrue(proof['openAppWhenRun']); self.assertTrue(proof['reservedAppleWordAbsent'])
            for reserved in ['Apple', 'APPLE', 'aPpLe', 'AppleWatch']:
                # This exact compiled description was rejected by Apple 90626.
                bad = {**action, 'descriptionMetadata': {'descriptionText': {'key': f'Начать запись встречи микрофоном {reserved} Watch.'}}}
                write(bad)
                with self.subTest(reserved=reserved), self.assertRaisesRegex(ValueError, '90626'):
                    preview.app_intents_metadata(app)
            for change in [{'identifier': 'OtherIntent'}, {'openAppWhenRun': False},
                           {'title': {'key': ''}}, {'descriptionMetadata': {'descriptionText': {'key': '  '}}}]:
                write({**action, **change})
                with self.subTest(change=change), self.assertRaises(ValueError): preview.app_intents_metadata(app)

    def test_compiled_intent_metadata_is_required_and_size_bounded(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory); path = app/'Metadata.appintents/extract.actionsdata'; path.parent.mkdir()
            with self.assertRaises(FileNotFoundError): preview.app_intents_metadata(app)
            for data in [b'{broken', b'[]', b'{}']:
                path.write_bytes(data)
                with self.subTest(data=data), self.assertRaises(ValueError): preview.app_intents_metadata(app)
            path.write_bytes(b'x'*(1024*1024+1))
            with self.assertRaisesRegex(ValueError, '1 MiB'): preview.app_intents_metadata(app)

    def test_preflight_retains_actual_help_before_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            def help_result(*arguments, **kwargs):
                return SimpleNamespace(returncode=0, stdout='Usage: simctl ' + arguments[1] + ' <device>', stderr='')
            with patch.object(preview, 'simctl', side_effect=help_result) as command, patch.object(preview.subprocess, 'run', return_value=SimpleNamespace(stdout='TestingEnvironmentVariables', returncode=0)), patch.object(preview, 'sdk_system_api', return_value={'widgetUIAPI': 'XCUIDevice.shared.press(.home); XCUIScreen.main.screenshot()'}):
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
            (headers / 'XCUIDevice.h').write_text('XCT_SWIFT_UI_ACTOR\ntypedef NS_ENUM(NSUInteger, XCUIDeviceButton) { XCUIDeviceButtonHome };\n')
            (headers / 'XCUIScreen.h').write_text('@property (class, readonly) XCUIScreen *mainScreen;\n')
            def selected(command, **kwargs):
                return SimpleNamespace(stdout={'--show-sdk-path': str(sdk), '--show-sdk-platform-path': str(platform), '--show-sdk-version': '26.2'}[command[-1]])
            with patch.object(preview.subprocess, 'run', side_effect=selected):
                proof = preview.sdk_system_api(root)
            self.assertEqual(proof['watchSimulatorSDK'], '26.2')
            self.assertEqual(proof['widgetUIAPI'], 'XCUIDevice.shared.press(.home); XCUIScreen.main.screenshot()')
            self.assertEqual(len(proof['installedHeaderDeclarations']), 2)
            self.assertIn('XCUIDeviceButtonHome', (root / 'Watch-Driver-Help.txt').read_text())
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
                return SimpleNamespace(returncode=0, stdout='', stderr='')
            with patch.dict(preview.os.environ, {'RUNNER_TEMP': directory}), patch.object(preview, 'verify_host_help', return_value={}), patch.object(preview.OCR, 'compile_helper', return_value=Path(directory)/'WatchOCR'), patch.object(preview.OCR, 'preflight') as warm, patch.object(preview, 'simctl', side_effect=simulate) as command, patch.object(preview.subprocess, 'run', return_value=SimpleNamespace(returncode=1)):
                self.assertEqual(preview.main(), 1)
                warm.assert_not_called()
            mutations = [call.args for call in command.call_args_list if call.args[0] in ('boot', 'shutdown', 'delete')]
            self.assertEqual(mutations, [('boot', device), ('shutdown', device), ('delete', device)])
            evidence = json.loads((Path(directory) / 'Watch-Recording.json').read_text())
            self.assertTrue(evidence['ownedSimulatorDeleted'])
            self.assertEqual(evidence['result'], 'failed')
            self.assertEqual(evidence['simulatorLifecycle'][-1]['outcome'], 'timeout')

    def startup_inventory(self):
        return {'runtimes': [{'identifier': 'runtime', 'name': 'watchOS 26.2', 'version': '26.2', 'isAvailable': True}],
                'devices': {'runtime': [{'udid': 'borrowed-watch', 'name': 'Apple Watch Ultra 3', 'isAvailable': True,
                                         'deviceTypeIdentifier': 'watch-type'}]},
                'devicetypes': [{'identifier': 'watch-type'}]}

    def test_real_helper_compilation_failure_never_creates_device_or_starts_vision(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch.dict(preview.os.environ, {'RUNNER_TEMP': directory}), \
                    patch.object(preview, 'verify_host_help', return_value={}), \
                    patch.object(preview.OCR, 'compile_helper', side_effect=preview.subprocess.CalledProcessError(1, 'swiftc')), \
                    patch.object(preview.OCR, 'preflight') as warm, patch.object(preview, 'simctl') as command:
                self.assertEqual(preview.main(), 1)
            warm.assert_not_called(); command.assert_not_called()
            self.assertFalse(json.loads((Path(directory)/'Watch-Recording.json').read_text())['releaseProof'])

    def test_boot_timeout_retains_bounded_bytes_and_cleans_only_owned_device_without_vision(self):
        device = str(uuid.uuid4()); events = []
        failure = preview.subprocess.TimeoutExpired('simctl bootstatus', 120,
                    output=b'Waiting for Data Migration\n' + b'x'*9000, stderr=b'actual boot stderr\xff')
        with tempfile.TemporaryDirectory() as directory:
            def compile_helper(output): events.append('compile'); return output/'WatchOCR'
            def simulate(*arguments, **kwargs):
                events.append(arguments[0])
                if arguments[0] == 'list': return SimpleNamespace(stdout=json.dumps(self.startup_inventory()))
                if arguments[0] == 'create': return SimpleNamespace(stdout=device)
                if arguments[0] == 'bootstatus':
                    self.assertEqual(kwargs['timeout'], 120); raise failure
                return SimpleNamespace(returncode=0, stdout='actual ' + arguments[0], stderr='')
            with patch.dict(preview.os.environ, {'RUNNER_TEMP': directory}), \
                    patch.object(preview, 'verify_host_help', return_value={}), \
                    patch.object(preview.OCR, 'compile_helper', side_effect=compile_helper), \
                    patch.object(preview.OCR, 'preflight') as warm, patch.object(preview, 'simctl', side_effect=simulate) as command:
                self.assertEqual(preview.main(), 1)
            self.assertEqual(events, ['compile', 'list', 'create', 'boot', 'bootstatus', 'shutdown', 'delete'])
            warm.assert_not_called()
            evidence = json.loads((Path(directory)/'Watch-Recording.json').read_text())
            actual = evidence['simulatorLifecycle'][1]
            self.assertEqual(actual['stage'], 'bootstatus'); self.assertEqual(actual['device'], device)
            self.assertEqual(actual['outcome'], 'timeout'); self.assertEqual(actual['timeoutSeconds'], 120)
            self.assertIsNone(actual['returnCode']); self.assertGreaterEqual(actual['elapsedMs'], 0)
            self.assertTrue(actual['stdout'].startswith('Waiting for Data Migration\n'))
            self.assertEqual(len(actual['stdout']), 8192); self.assertTrue(actual['stdoutTruncated'])
            self.assertEqual(actual['stdoutBytes'], len(failure.stdout)); self.assertIn('actual boot stderr', actual['stderr'])
            self.assertEqual(evidence['driverError'], str(failure)); self.assertTrue(evidence['ownedSimulatorDeleted'])
            self.assertEqual(command.call_args_list[-1].args, ('delete', device))

    def test_lifecycle_nonzero_preserves_actual_text_and_original_error(self):
        evidence = {}; device = str(uuid.uuid4())
        failure = preview.subprocess.CalledProcessError(7, 'simctl boot', output='boot refused', stderr='actual stderr')
        with patch.object(preview, 'simctl', side_effect=failure):
            with self.assertRaises(preview.subprocess.CalledProcessError) as caught:
                preview.lifecycle_command(evidence, 'boot', device)
        self.assertIs(caught.exception, failure)
        actual = evidence['simulatorLifecycle'][0]
        self.assertEqual(actual['returnCode'], 7); self.assertEqual(actual['outcome'], 'error')
        self.assertEqual(actual['stdout'], 'boot refused'); self.assertEqual(actual['stderr'], 'actual stderr')

    def test_fixture_preflight_runs_after_verified_install_and_failure_still_deletes_owned_device(self):
        device = str(uuid.uuid4()); events = []
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory); app = output/'Watch-DerivedData/Build/Products/Debug-watchsimulator/DoompileWatch.app'
            app.mkdir(parents=True)
            def compile_helper(folder): events.append('compile'); return folder/'WatchOCR'
            def simulate(*arguments, **kwargs):
                events.append(arguments[0])
                if arguments[0] == 'list': return SimpleNamespace(stdout=json.dumps(self.startup_inventory()))
                if arguments[0] == 'create': return SimpleNamespace(stdout=device)
                if arguments[0] == 'get_app_container': return SimpleNamespace(stdout=str(app))
                return SimpleNamespace(returncode=0, stdout='{}', stderr='')
            def url_types(bundle): events.append('URL:' + str(bundle)); return []
            def privacy(bundle): events.append('privacy:' + str(bundle)); return {}
            def intents(bundle): events.append('intents:' + str(bundle)); return {'fileSHA256': 'same-compiled-metadata'}
            def warm(folder, binary):
                self.assertEqual(binary, output/'WatchOCR')
                self.assertEqual(events[-3:], ['URL:' + str(app), 'privacy:' + str(app), 'intents:' + str(app)])
                events.append('fixtures'); raise ValueError('actual fixture failure')
            with patch.dict(preview.os.environ, {'RUNNER_TEMP': directory}), \
                    patch.object(preview, 'verify_host_help', return_value={}), \
                    patch.object(preview.OCR, 'compile_helper', side_effect=compile_helper), \
                    patch.object(preview.OCR, 'preflight', side_effect=warm), \
                    patch.object(preview, 'simctl', side_effect=simulate), \
                    patch.object(preview.subprocess, 'run', return_value=SimpleNamespace(returncode=0)), \
                    patch.object(preview, 'app_url_types', side_effect=url_types), \
                    patch.object(preview, 'app_privacy', side_effect=privacy), \
                    patch.object(preview, 'app_intents_metadata', side_effect=intents), \
                    patch.object(preview, 'system_inventory', return_value='actual.inventory.Shell'), \
                    patch.object(preview, 'prepare_xctestrun', return_value=(output/'run.xctestrun', 'actual.runner', app)), \
                    patch.object(preview.OCR, 'run_tests') as run_tests:
                self.assertEqual(preview.main(), 1)
            self.assertLess(events.index('compile'), events.index('create'))
            self.assertLess(events.index('bootstatus'), events.index('install'))
            self.assertLess(events.index('install'), events.index('fixtures'))
            self.assertEqual(events[-3:], ['fixtures', 'shutdown', 'delete'])
            run_tests.assert_not_called()
            evidence = json.loads((output/'Watch-Recording.json').read_text())
            self.assertEqual(evidence['driverError'], 'actual fixture failure')
            self.assertTrue(evidence['ownedSimulatorDeleted']); self.assertFalse(evidence['releaseProof'])

    def test_two_named_product_cases_must_pass_without_skips_or_expected_failures(self):
        complete = {'passedTests': 2, 'totalTestCount': 2, 'failedTests': 0, 'skippedTests': 0, 'expectedFailures': 0}
        self.assertTrue(preview.complete_watch_summary(complete))
        for change in [{'passedTests': 1}, {'totalTestCount': 3}, {'failedTests': 1}, {'skippedTests': 1}, {'expectedFailures': 1}]:
            self.assertFalse(preview.complete_watch_summary({**complete, **change}))

    def inventory(self):
        return {'actual.inventory.Shell': {'CFBundleIdentifier': 'actual.inventory.Shell', 'CFBundleExecutable': 'Carousel', 'ApplicationType': 'System'},
                'app.doompile.watchkitapp': {'CFBundleName': 'Doompile', 'ApplicationType': 'User'}}

    def test_system_shell_is_derived_from_actual_inventory_and_raw_data_is_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            text = json.dumps(self.inventory())
            self.assertEqual(preview.system_inventory(text, output), 'actual.inventory.Shell')
            self.assertEqual((output / 'Watch-System-Inventory.raw.txt').read_text(), text)
            actual = json.loads((output / 'Watch-System-Inventory.json').read_text())
            self.assertEqual(actual['shellCandidates'][0]['bundleIdentifier'], 'actual.inventory.Shell')
            self.assertEqual(actual['applications'], self.inventory())

    def test_plist_and_openstep_inventory_use_public_format_conversion(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            text = plistlib.dumps(self.inventory()).decode()
            self.assertEqual(preview.system_inventory(text, output), 'actual.inventory.Shell')
            with patch.object(preview.subprocess, 'run', return_value=SimpleNamespace(stdout=json.dumps(self.inventory()))) as convert:
                self.assertEqual(preview.system_inventory('OpenStep inventory fixture', output), 'actual.inventory.Shell')
            self.assertEqual(convert.call_args.args[0], ['plutil', '-convert', 'json', '-o', '-', '-'])

    def test_missing_or_ambiguous_shell_fails_with_diagnostic_inventory(self):
        for entries in [{}, {**self.inventory(), 'another.Shell': {'CFBundleName': 'Carousel'}}]:
            with tempfile.TemporaryDirectory() as directory:
                output = Path(directory)
                with self.assertRaisesRegex(ValueError, 'No unique Watch shell'):
                    preview.system_inventory(json.dumps(entries), output)
                self.assertTrue((output / 'Watch-System-Inventory.json').is_file())

    def test_shell_info_is_read_from_the_actual_selected_runtime(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            bundle = output / 'watchOS26.2.simruntime'
            app = bundle / 'Contents/Resources/RuntimeRoot/System/Library/CoreServices/Carousel.app'
            app.mkdir(parents=True)
            metadata = {'CFBundleIdentifier': 'actual.runtime.WatchShell', 'CFBundleExecutable': 'Carousel'}
            (app / 'Info.plist').write_bytes(plistlib.dumps(metadata))
            runtime = {'identifier': 'selected-watch', 'name': 'watchOS 26.2', 'isAvailable': True, 'bundlePath': str(bundle)}
            self.assertEqual(preview.system_inventory('{}', output, runtime), 'actual.runtime.WatchShell')
            result = json.loads((output / 'Watch-System-Inventory.json').read_text())
            self.assertEqual(result['registeredShellCandidates'], [])
            observed = result['runtimeBundleMetadata']
            self.assertEqual(observed['runtimeIdentifier'], 'selected-watch')
            self.assertEqual(observed['bundles'][0]['metadata'], metadata)
            self.assertTrue(observed['bundles'][0]['infoSHA256'])

    def test_runtime_inventory_fallback_is_bounded_and_read_only(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            root = output / 'watchOS26.2.simruntime/Contents/Resources/RuntimeRoot'
            core = root / 'System/Library/CoreServices'; core.mkdir(parents=True)
            app = core / 'Carousel.app'; app.mkdir()
            (app / 'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': 'actual.runtime.Shell'}))
            apps = {'system.App': {'ApplicationType': 'System', 'Path': str(root / 'Applications/App.app')}}
            runtime = {'identifier': 'selected-watch', 'name': 'watchOS 26.2', 'isAvailable': True}
            self.assertEqual(preview.system_inventory(json.dumps(apps), output, runtime), 'actual.runtime.Shell')
            (app / 'Info.plist').write_bytes(b'x' * 65537)
            with self.assertRaisesRegex(ValueError, 'bounded size'):
                preview.system_inventory(json.dumps(apps), output, runtime)
            self.assertIn('bounded size', json.loads((output / 'Watch-System-Inventory.json').read_text())['runtimeDiscoveryError'])
            self.assertEqual((app / 'Info.plist').stat().st_size, 65537)

    def test_product_driver_requires_widget_activation_without_start_fallback(self):
        source = (ROOT / 'apps/watch/WatchUITests.swift').read_text()
        self.assertEqual(set(re.findall(r'func (test\w+)\(', source)), set(preview.PRODUCT_TESTS))
        self.assertNotIn('XCTSkip', source); self.assertNotIn('app.open(', source)
        self.assertNotIn('openSystemURL', source); self.assertNotIn('app.tap()', source)
        self.assertIn('neutralHeader.tap()', source)
        self.assertIn('executionTimeAllowance = 90', source)
        widget = source.split('func testSmartStackWidgetColdLaunch()', 1)[1]
        self.assertIn('app.launchArguments = []; app.launchEnvironment = [:]', widget)
        after_bootstrap = widget.split('app.launch()', 1)[1]
        self.assertIn('app.terminate()', after_bootstrap)
        before_actual_tap = after_bootstrap.split('try finishOCRWidgetInstallation', 1)[0]
        self.assertNotIn('app.launch()', before_actual_tap.split('app.terminate()', 1)[1])
        self.assertIn('systemControl(system, labels: ["Edit", "Изменить"]', widget)
        self.assertIn('for attempt in 0..<3', widget)
        self.assertIn('guard face.exists else', widget)
        self.assertIn('CGVector(dx: 105.5, dy: 249)', widget)
        self.assertIn('thenDragTo: origin.withOffset(CGVector(dx: 105.5, dy: 60))', widget)
        self.assertNotIn('CGVector(dx: 105, dy: 237)', widget)
        self.assertIn('try tapOCR(stack, labels: ["Edit", "Изменить"]', widget)
        self.assertLess(widget.index('guard hasOCR(editor, labels: ["Your Widgets"])'), widget.index('let addLabels'))
        self.assertLess(widget.index('guard hasOCR(freshEditor, labels: ["Your Widgets"])'), widget.index('CGVector(dx: 105, dy: 112.5)'))
        self.assertIn('CGVector(dx: 105, dy: 112.5)', widget)
        self.assertIn('Actual native gallery heading was not recognized', source)
        self.assertIn('measured-plus-before-tap', widget)
        self.assertIn('XCTAssertEqual(viewport.width, 211', widget)
        self.assertIn('XCTAssertEqual(viewport.height, 257', widget)
        self.assertIn('try finishOCRWidgetInstallation(system: system, app: app)', widget)
        self.assertIn('Your Widgets', source)
        self.assertIn('Exact OCR target did not remain stable in bounded fresh frames', source)
        self.assertIn('withVelocity: .slow, thenHoldForDuration: 0.3', source)
        self.assertNotIn('system.windows.firstMatch.swipeUp()', source)
        self.assertIn('error.domain == "WatchOCRTarget" && error.code == 2', source)
        self.assertIn('previousScrollUp.toggle()', source)
        self.assertIn('for _ in 0..<3 where !hasOCR(frame, labels: addLabels + [recordingLabel, "Your Widgets"])', source)
        self.assertIn('let recordingLabel = "Записать встречу"', source)
        self.assertIn('try ocrMatch(frame, labels: [$0])', source)
        self.assertIn('try tapOCR(frame, labels: [add]', source)
        self.assertIn('try tapOCR(frame, labels: [recordingLabel]', source)
        self.assertNotIn('configurationLabels', source)
        self.assertIn('actual-own-widget-before-add', source)
        self.assertIn('Actual own-widget controls did not render in bounded OCR waits', source)
        self.assertNotIn('try tapOCR(frame, labels: ["All Apps", "All Widgets"]', source)
        self.assertIn('currentSHA=', source)
        self.assertIn('Date().timeIntervalSince(fresh.time) < 5', source)
        self.assertIn('app.wait(for: .runningForeground', widget)
        self.assertIn('watch-widget-recording-persisted', widget)
        self.assertIn('let persistedApp = stage == "persisted-app"', source)
        self.assertIn('let viewport = persistedApp ? app.frame : system.frame', source)
        self.assertIn('try ocrFrame("persisted-app", system: system, app: app)', widget)
        self.assertIn('try ocrMatch(persisted, labels: ["На часах: 1"])', widget)
        self.assertIn('try ocrMatch(persisted, labels: ["Записать встречу"])', widget)
        self.assertIn('Date().timeIntervalSince(persisted.time) < 5', widget)
        self.assertIn('guard persistedPainted else', widget)
        self.assertIn('persistedImage.name = "watch-widget-recording-persisted"', widget)
        self.assertNotIn('.activate()', widget)
        self.assertNotIn('XCTFail("DIAGNOSTICS ONLY:', widget)
        self.assertIn('XCUIDevice.shared.press(.home)', widget)
        self.assertIn('XCUIScreen.main.screenshot()', source)
        self.assertFalse(preview.WIDGET_DISCOVERY_ONLY)
        self.assertNotIn('com.apple.Carousel', source)
        host = (ROOT / '.agents/ci/watch_preview.py').read_text()
        self.assertIn("simctl('delete', device, check=False, timeout=20)", host)
        self.assertNotIn("simctl('delete', 'all'", host)
        self.assertNotIn('context_journal_proof', host)


if __name__ == '__main__':
    unittest.main()
