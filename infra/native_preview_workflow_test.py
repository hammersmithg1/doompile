"""Execute preview workflow selection and result guards without Xcode."""
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import tempfile
import textwrap
import unittest


WORKFLOW = Path(__file__).resolve().parents[1] / '.github/workflows/native-preview.yml'
CASES = {
    ('ios', 'daily'): ['testDailyPreview', 'testDailyComposerPreview'],
    ('ios', 'both'): ['testDailyPreview', 'testEditorPreview'],
    ('ios', 'editor'): ['testEditorPreview', 'testMessageBoundaryPreview'],
    ('ios', 'keyboard'): ['testKeyboardCommandsPreview', 'testChecklistAfterRelaunchPreview'],
    ('ios', 'gestures'): ['testBlockGesturesPreview', 'testInboxSwipesPreview'],
    ('ios', 'history'): ['testHistoryPreview'],
    ('ios', 'agents'): ['testAgentConnectionPreview', 'testAgentPreview'],
    ('ios', 'navigation'): ['testNavigationPreview', 'testBackSwipePreview'],
    ('ios', 'task'): ['testNativeTaskInputPreview'],
    ('ios', 'meeting'): ['testMeetingRecordingPreview'],
    ('ios', 'context'): ['testPlanningPreview', 'testTaskSearchPreview'],
    ('ios', 'agenda'): ['testAgendaPreview', 'testPlanActionsPreview'],
    ('ios', 'library'): ['testLibraryPreview', 'testOutlinePreview'],
    ('ios', 'tickets'): ['testTicketPreview'],
    ('ios', 'organize'): ['testTreeDragPreview', 'testBoardPreview'],
    ('ios', 'integrations'): ['testCalendarPreview', 'testPeoplePreview'],
    ('ios', 'links'): ['testLinksPreview'],
    ('ios', 'photo'): ['testPhotoPreview', 'testPhotoRecoveryPreview'],
    ('ios', 'share'): ['testSharePreview'],
    ('ios', 'files'): ['testFilesPreview'],
    ('macos', 'files'): ['testFilesPreview'],
    ('ios', 'safari'): ['testSafariPermissionsPreview', 'testSafariSearchPreview'],
    ('ios', 'safari-recovery'): ['testSafariPermissionsPreview', 'testSafariSearchRecoveryPreview'],
    ('macos', 'daily'): ['testDailyPreview', 'testDailyComposerPreview'],
    ('macos', 'both'): ['testDailyPreview', 'testEditorPreview'],
    ('macos', 'editor'): ['testEditorPreview', 'testMessageBoundaryPreview'],
    ('macos', 'agents'): ['testAgentConnectionPreview', 'testAgentPreview'],
    ('macos', 'navigation'): ['testNavigationPreview', 'testDesktopKeysPreview'],
    ('macos', 'meeting'): ['testMeetingRecordingPreview'],
    ('macos', 'context'): ['testPlanningPreview', 'testTaskSearchPreview'],
    ('macos', 'agenda'): ['testAgendaPreview', 'testPlanActionsPreview'],
    ('macos', 'library'): ['testLibraryPreview', 'testOutlinePreview', 'testWindowResizePreview'],
    ('macos', 'tickets'): ['testTicketPreview'],
    ('macos', 'organize'): ['testTreeDragPreview', 'testBoardPreview'],
    ('macos', 'integrations'): ['testCalendarPreview', 'testPeoplePreview'],
    ('macos', 'links'): ['testLinksPreview'],
    ('macos', 'photo'): ['testPhotoPreview', 'testClipboardPreview', 'testPhotoCancellationPreview'],
}


class NativePreviewWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = WORKFLOW.read_text()
        step = re.search(
            r'- name: Exercise selected native UI without compiling\n.*?        run: \|\n(.*?)(?=\n      - )',
            cls.source, re.S,
        )
        if step is None:
            raise AssertionError('The preview exercise step is missing')
        script = textwrap.dedent(step[1])
        recording = script.index('if [ "$PREVIEW_PLATFORM" = ios ]; then\n  xcrun simctl io')
        cls.selection = script[:recording]
        cls.result_guard = cls.selection + script[script.index('python3 - "$PREVIEW_OUTPUT/tests.json"'):]
        options = re.search(
            r'- name: Validate preview options\n        run: \|\n(.*?)(?=\n      - )',
            cls.source, re.S,
        )
        if options is None:
            raise AssertionError('The early preview option guard is missing')
        cls.option_guard = textwrap.dedent(options[1])
        cls.guard_position = options.start()

    def check_options(self, requested_platform, platform, scenario, *, runner_seed_key='',
                      runner_seed_storage_key='', seed_run=''):
        return subprocess.run(
            ['bash', '-e', '-c', self.option_guard],
            env={**os.environ, 'PREVIEW_REQUESTED_PLATFORM': requested_platform,
                 'PREVIEW_PLATFORM': platform, 'PREVIEW_SCENARIO': scenario,
                 'PREVIEW_RUNNER_SEED_KEY': runner_seed_key,
                 'PREVIEW_RUNNER_SEED_STORAGE_KEY': runner_seed_storage_key,
                 'PREVIEW_SEED_RUN': seed_run},
            capture_output=True, text=True,
        )

    def test_ios_preserves_project_signing_and_checks_share_group_and_photo_before_exercise(self):
        source = self.source
        self.assertEqual(source.count('CODE_SIGN_ENTITLEMENTS='), 1)
        self.assertIn('if [ "$PREVIEW_PLATFORM" = macos ]; then signing+=(CODE_SIGN_ENTITLEMENTS=); fi', source)
        self.assertIn('"${signing[@]}" build-for-testing', source)
        group_check = source.index('get_app_container "$PREVIEW_SIMULATOR" app.doompile group.app.doompile')
        self.assertLess(source.index('Verify the installed iOS share container'), group_check)
        start = source.index('run: bash .agents/ci/preview_photo.sh start')
        check = source.index('run: bash .agents/ci/preview_photo.sh check')
        self.assertLess(source.index('Start preview destination'), start)
        self.assertLess(start, source.index('id: shell'))
        compile_probe = source.index('apps/ios/Share/SharedInbox.swift scripts/preview-share.swift')
        run_probe = source.index('xcrun simctl spawn "$PREVIEW_SIMULATOR" "$RUNNER_TEMP/preview-share"')
        self.assertLess(group_check, compile_probe)
        self.assertLess(compile_probe, run_probe)
        self.assertLess(run_probe, check)
        self.assertLess(check, source.index('Exercise selected native UI'))
        selector = "if: matrix.platform == 'ios' && (inputs.scenario == 'photo' || inputs.scenario == 'share')"
        for position in (start, check):
            self.assertEqual(source[:position].rstrip().splitlines()[-1].strip(), selector)

    def test_only_photo_scenarios_start_the_simulator_before_downloads(self):
        source = self.source
        select = source.index('- name: Start preview destination')
        photo = source.index('- name: Start loading the local photo')
        boot = source.index('- name: Boot iOS Simulator after downloads')
        self.assertLess(source.index('Unpack the selected native shell'), boot)
        self.assertLess(source.index('actions/setup-node@'), boot)
        self.assertLess(boot, source.index('- run: npm ci'))
        self.assertIn("if: matrix.platform == 'ios' && inputs.scenario != 'photo' && inputs.scenario != 'share'",
                      source[boot:source.index('- run: npm ci')])
        self.assertEqual(source.count('xcrun simctl boot '), 2)
        self.assertIn('xcrun simctl boot "$PREVIEW_SIMULATOR"', source[boot:source.index('- run: npm ci')])
        self.assertIn('xcrun simctl bootstatus "$PREVIEW_SIMULATOR" -b', source[boot:])
        script = textwrap.dedent(source[select:photo].split('run: |', 1)[1])
        script = script.replace('${{ steps.fingerprint.outputs.arch }}', 'arm64')
        script = script.replace('$(python3 .agents/ci/select_ios_simulator.py)', 'device-id')
        script = script.replace('xcrun simctl boot', 'echo boot')
        for platform, scenario in CASES:
            with self.subTest(platform=platform, scenario=scenario):
                result = subprocess.run(
                    ['bash', '-eu', '-c', script],
                    env={**os.environ, 'GITHUB_ENV': os.devnull, 'PREVIEW_PLATFORM': platform,
                         'PREVIEW_SCENARIO': scenario}, capture_output=True, text=True, check=True,
                )
                early = platform == 'ios' and scenario in ('photo', 'share')
                self.assertEqual(result.stdout.strip(), 'boot device-id' if early else '')

    def test_only_safari_finishes_its_cold_boot_before_npm_ci(self):
        boot = self.source.index('- name: Boot iOS Simulator after downloads')
        block = self.source[boot:self.source.index('- run: npm ci', boot)]
        script = textwrap.dedent(block.split('run: |', 1)[1])
        for scenario in ('safari', 'safari-recovery', 'editor', 'history'):
            for status in (0, 1):
                with self.subTest(scenario=scenario, status=status):
                    result = subprocess.run(
                        ['bash', '-eu', '-c', 'xcrun() { echo "$*"; return "$EXIT_CODE"; }\n' + script],
                        env={**os.environ, 'PREVIEW_SIMULATOR': 'test-device',
                             'PREVIEW_SCENARIO': scenario, 'EXIT_CODE': str(status)},
                        text=True, capture_output=True)
                    if scenario in ('safari', 'safari-recovery'):
                        self.assertEqual(result.stdout.strip(), 'simctl bootstatus test-device -b')
                        self.assertEqual(result.returncode, status)
                    else:
                        self.assertEqual(result.stdout.strip(), 'simctl boot test-device')
                        self.assertEqual(result.returncode, 0)

    def test_simulator_photo_is_loaded_once_and_boot_or_add_failure_stops_the_run(self):
        script = WORKFLOW.parents[2] / '.agents/ci/preview_photo.sh'
        for fail in ('', 'bootstatus', 'addmedia'):
            with self.subTest(fail=fail), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                command = root / 'xcrun'
                command.write_text(
                    '#!/bin/bash\n'
                    'echo "$*" >>"$RUNNER_TEMP/calls"\n'
                    'if [ "$2" = "$FAIL" ]; then exit 7; fi\n'
                    'for n in {1..100}; do test ! -f "$RUNNER_TEMP/ready" || exit 0; sleep 0.05; done\n'
                    'exit 9\n'
                )
                command.chmod(0o755)
                env = {**os.environ, 'RUNNER_TEMP': temp, 'PREVIEW_SIMULATOR': 'test-device',
                       'FAIL': fail, 'PATH': temp + os.pathsep + os.environ['PATH']}
                subprocess.run(['bash', script, 'start'], env=env, check=True, timeout=4)
                (root / 'ready').touch()
                check = subprocess.run(['bash', script, 'check'], env=env, capture_output=True,
                                       text=True, timeout=10)
                self.assertEqual(check.returncode, 1 if fail else 0, check.stderr)
                expected = ['simctl bootstatus test-device -b']
                if fail != 'bootstatus':
                    expected.append('simctl addmedia test-device apps/web/public/brand/app-192.png')
                self.assertEqual((root / 'calls').read_text().splitlines(), expected)

    def test_preview_transport_only_runs_for_ios_meeting_and_requires_the_probe_and_xctest(self):
        source = self.source
        setup = source.split('Prepare microphone for meeting preview', 1)[1].split('      - name:', 1)[0]
        self.assertIn("if: matrix.platform == 'ios' && inputs.scenario == 'meeting'", setup)
        self.assertIn('apps/native/AudioRecordingStore.swift', setup)
        self.assertIn('scripts/preview-upload.swift -o "$RUNNER_TEMP/preview-upload"', setup)
        start = source.index('node --import tsx scripts/preview-audio.ts')
        self.assertEqual(source[:start].rstrip().splitlines()[-1].strip(),
                         'if [ "$PREVIEW_PLATFORM/$PREVIEW_SCENARIO" = ios/meeting ]; then')
        test = source.index('xcodebuild test-without-building -xctestrun "$run_file"')
        self.assertLess(start, test)
        self.assertIn('test -s "$run_file"', source[start:test])
        self.assertIn('wait "$coordinator" || probe_status=$?', source[test:])
        self.assertIn('test "${probe_status:-0}" -eq 0', source[test:])
        self.assertNotIn('preview-audio.ts', (WORKFLOW.parent / 'web.yml').read_text())

    def test_only_extended_ios_scenarios_have_larger_per_test_caps(self):
        self.assertIn('-maximum-test-execution-time-allowance "$maximum"', self.source)
        self.assertRegex(self.source, r'Exercise selected native UI without compiling\n(?: *#.*\n)* *timeout-minutes: 12\n')
        limits = {('ios', 'meeting'): 300, ('ios', 'context'): 240, ('ios', 'history'): 300,
                  ('ios', 'daily'): 240, ('ios', 'both'): 240, ('ios', 'photo'): 300,
                  ('ios', 'integrations'): 240, ('ios', 'library'): 240, ('ios', 'organize'): 240,
                  ('ios', 'navigation'): 210, ('ios', 'files'): 240}
        driver = (WORKFLOW.parents[2] / 'apps/native/PreviewTests.swift').read_text()
        daily = driver.split('func testDailyPreview() {', 1)[1].split('\n    }', 1)[0]
        self.assertIn('resetWorkspaceAfterTest = true', daily)
        ios_budget = daily.split('#if os(iOS)', 1)[1].split('#endif', 1)[0]
        self.assertIn('executionTimeAllowance = 240', ios_budget)
        # xcodebuild clamps individual XCTest allowances, including cleanup.
        board = driver.split('func testBoardPreview() {', 1)[1].split('#endif', 1)[0]
        self.assertIn('executionTimeAllowance = 240', board)
        files = driver.split('func testFilesPreview() {', 1)[1].split('#else', 1)[0]
        self.assertIn('executionTimeAllowance = 240', files)
        navigation = driver.split('func testNavigationPreview() {', 1)[1].split('#else', 1)[0]
        self.assertIn('executionTimeAllowance = 210', navigation)
        photo = driver.split('func testPhotoPreview() throws {', 1)[1].split('#endif', 1)[0]
        recovery = driver.split('func testPhotoRecoveryPreview() {', 1)[1].split('\n    }', 1)[0]
        self.assertIn('executionTimeAllowance = 240', photo)
        self.assertIn('executionTimeAllowance = 300', recovery)
        for platform, scenario in CASES:
            with self.subTest(platform=platform, scenario=scenario):
                cap = subprocess.check_output(
                    ['bash', '-e', '-c', self.selection + '\necho "$maximum"'],
                    env={**os.environ, 'PREVIEW_PLATFORM': platform, 'PREVIEW_SCENARIO': scenario},
                    text=True,
                )
                self.assertEqual(int(cap.strip()), limits.get((platform, scenario), 180))

    def test_supported_scenarios_pass_the_early_guard(self):
        for platform, scenario in CASES:
            with self.subTest(platform=platform, scenario=scenario):
                result = self.check_options(platform, platform, scenario)
                self.assertEqual(result.returncode, 0, result.stderr)
        for platform in ('ios', 'macos'):
            for scenario in ('daily', 'both', 'meeting', 'context', 'agenda', 'library', 'organize', 'tickets', 'integrations', 'links', 'photo'):
                with self.subTest(requested='both', platform=platform, scenario=scenario):
                    result = self.check_options('both', platform, scenario)
                    self.assertEqual(result.returncode, 0, result.stderr)

    def test_runner_storage_alias_requires_an_explicit_valid_single_platform_seed(self):
        key, storage = 'a' * 64, 'b' * 64
        for platform, scenario in (('ios', 'safari'), ('macos', 'daily')):
            with self.subTest(platform=platform):
                result = self.check_options(platform, platform, scenario,
                                            runner_seed_key=key, runner_seed_storage_key=storage)
                self.assertEqual(result.returncode, 0, result.stderr)
        cases = [
            ('ios', 'ios', '', storage, ''),
            ('ios', 'ios', key, 'b' * 63, ''),
            ('ios', 'ios', key, 'B' * 64, ''),
            ('ios', 'ios', key, storage + '\n', ''),
            ('ios', 'ios', 'bad', storage, ''),
            ('both', 'ios', key, storage, ''),
            ('ios', 'macos', key, storage, ''),
            ('ios', 'ios', key, storage, '123'),
        ]
        for requested, actual, selected_key, storage_key, seed_run in cases:
            with self.subTest(requested=requested, actual=actual, key=selected_key,
                              storage=storage_key, seed_run=seed_run):
                result = self.check_options(requested, actual, 'daily',
                                            runner_seed_key=selected_key,
                                            runner_seed_storage_key=storage_key, seed_run=seed_run)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('runner', result.stderr.lower())
        self.assertLess(self.guard_position, self.source.index('- name: Normalize generated native inputs'))
        self.assertLess(self.guard_position, self.source.index('- name: Identify native inputs'))

    def test_mac_crash_keeps_only_the_preview_stack_in_full_diagnostics(self):
        helper = 'scripts/preview-mac-crash.py'
        self.assertIn(f'python3 {helper} "$PREVIEW_OUTPUT"', self.source)
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            (out / 'test.log').touch()
            reports = out / 'Library/Logs/DiagnosticReports'
            reports.mkdir(parents=True)
            env = dict(os.environ, HOME=tmp)

            def write(name, bundle):
                body = {
                    'bundleInfo': {'CFBundleIdentifier': bundle},
                    'exception': {'type': 'EXC_BAD_ACCESS', 'signal': 'SIGSEGV', 'message': 'sensitive'},
                    'usedImages': [{'name': 'Doompile', 'path': '/sensitive'}],
                    'threads': [{'frames': [{'imageIndex': 0, 'symbol': 'unrelated'}]},
                                {'triggered': True, 'frames': [{'imageIndex': 0, 'imageOffset': 45, 'symbol': 'resize'}]}],
                }
                path = reports / f'Doompile-{name}.ips'
                path.write_text('{"metadata":"sensitive"}\n' + json.dumps(body))
                return path

            run = ['python3', str(WORKFLOW.parents[2] / helper), tmp]
            old = write('old', 'app.doompile.macos')
            os.utime(old, (10, 10))
            write('other', 'another.app')
            (reports / 'Doompile-partial.ips').write_text('{}\n{')
            subprocess.run(run, check=True, env=env)
            output = out / 'mac-crash.log'
            self.assertFalse(output.exists())
            write('current', 'app.doompile.macos')
            subprocess.run(run, check=True, env=env)
            self.assertEqual(output.read_text(), 'EXC_BAD_ACCESS SIGSEGV (1 frames)\n0 Doompile +45 resize\n')

    def test_light_evidence_keeps_capture_layout_and_full_diagnostics_remain_available(self):
        uploads = re.findall(r'- uses: actions/upload-artifact@[^\n]+\n(.*?)(?=\n      - |\Z)', self.source, re.S)
        light = next(step for step in uploads if 'name: native-preview-evidence-${{ matrix.platform }}' in step)
        full = next(step for step in uploads if 'name: native-preview-${{ matrix.platform }}\n' in step)
        self.assertIn('if: always()', light)
        self.assertIn('if: always()', full)
        light_paths = [line.strip() for line in re.search(r'path: \|\n(.*?)(?=\n          \w)', light, re.S)[1].splitlines()]
        # Common PREVIEW_OUTPUT root retains captures/manifest.json and all
        # metadata/video names without an extra evidence directory in the ZIP.
        self.assertEqual(light_paths, [
            '${{ env.PREVIEW_OUTPUT }}/captures',
            '${{ env.PREVIEW_OUTPUT }}/*.json',
            '${{ env.PREVIEW_OUTPUT }}/*.mp4',
            '${{ env.PREVIEW_OUTPUT }}/test.log',
            '${{ env.PREVIEW_OUTPUT }}/safari-prewarm.png',
            '${{ env.PREVIEW_OUTPUT }}/safari-failure.png',
            '${{ env.PREVIEW_OUTPUT }}/safari-launch.log',
        ])
        self.assertIn('${{ env.PREVIEW_OUTPUT }}/diagnostics', full)
        self.assertIn('${{ env.PREVIEW_OUTPUT }}/*.log', full)
        self.assertNotIn('/diagnostics', light)
        self.assertNotIn('/*.log', light)
        self.assertIn('${{ env.PREVIEW_OUTPUT }}/safari-prewarm.png', full)
        self.assertIn('${{ env.PREVIEW_OUTPUT }}/safari-failure.png', full)

    def test_safari_launch_and_fallback_evidence_do_not_depend_on_xcresult(self):
        def step(name):
            match = re.search(r'- name: ' + re.escape(name) + r'\n(.*?)(?=\n      - )', self.source, re.S)
            self.assertIsNotNone(match)
            return match
        bootstrap = step('Prepare Safari before focused preview')
        failure = step('Collect independent Safari failure evidence')
        self.assertIn("matrix.platform == 'ios' && (inputs.scenario == 'safari' || inputs.scenario == 'safari-recovery')", bootstrap[1])
        self.assertIn('preview_safari.py prewarm --simulator "$PREVIEW_SIMULATOR" --output "$PREVIEW_OUTPUT" --defer-settings', bootstrap[1])
        self.assertGreater(bootstrap.start(), self.source.index('- name: Install current app for Safari preview'))
        self.assertLess(bootstrap.start(), self.source.index('- name: Exercise selected native UI without compiling'))
        self.assertGreater(failure.start(), self.source.index('- name: Exercise selected native UI without compiling'))
        self.assertLess(failure.start(), self.source.index('- name: Export captures and run evidence'))
        self.assertIn('always()', failure[1])
        self.assertIn("steps.hydrate.outcome == 'success' && job.status != 'success'", failure[1])
        self.assertIn('preview_safari.py failure --simulator "$PREVIEW_SIMULATOR" --output "$PREVIEW_OUTPUT"', failure[1])
        self.assertNotIn('Preview.xcresult', failure[1])

    def test_safari_global_appearance_restores_outside_xctest_even_when_ui_fails(self):
        step = re.search(r'- name: Exercise selected native UI without compiling\n.*?        run: \|\n(.*?)(?=\n      - )', self.source, re.S)
        script = textwrap.dedent(step[1])
        setup = script[script.index("coordinator=''\n"):script.index('trap cleanup_preview EXIT')]
        self.assertIn('stop_preview_child "$coordinator" TERM', setup)
        self.assertLess(setup.index('stop_preview_child "$coordinator"'), setup.index('preview_safari.py restore'))
        self.assertIn('preview_safari.py coordinate', script)
        verify = script.index('preview_safari.py check --simulator "$PREVIEW_SIMULATOR" --output "$PREVIEW_OUTPUT" --scenario "$PREVIEW_SCENARIO"')
        self.assertLess(script.index('xcodebuild test-without-building'), verify)
        self.assertLess(verify, script.index('python3 - "$PREVIEW_OUTPUT/tests.json"'))
        configure = script.index('preview_safari.py driver --simulator "$PREVIEW_SIMULATOR" --output "$PREVIEW_OUTPUT" --source "$run_file"')
        self.assertIn("run_file='${{ steps.hydrate.outputs.xctestrun }}'", script[:configure])
        self.assertIn('run_file="$PREVIEW_PRODUCTS/SafariTest.xctestrun"', script[configure:script.index('preview_safari.py coordinate')])
        self.assertLess(script.index('preview_safari.py coordinate'), script.index('xcodebuild test-without-building'))
        fallback = re.search(r'- name: Restore global Safari preview appearance\n(.*?)(?=\n      - )', self.source, re.S)
        self.assertIsNotNone(fallback)
        self.assertIn('always()', fallback[1])
        self.assertIn("steps.hydrate.outcome == 'success'", fallback[1])
        self.assertIn('preview_safari.py restore', fallback[1])
        self.assertNotIn('Preview.xcresult', fallback[1])
        for test_exit, restore_exit, expected in ((0, 0, 0), (23, 0, 23), (0, 17, 17), (23, 17, 23)):
            with self.subTest(test_exit=test_exit, restore_exit=restore_exit), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                executable = root / 'python3'
                executable.write_text('#!/bin/sh\nprintf "%s\\n" "$*" > "$PREVIEW_TRACE"\nexit "$PREVIEW_RESTORE_EXIT"\n')
                executable.chmod(0o755)
                result = subprocess.run(['bash', '-e', '-c', setup + '\ntrap cleanup_preview EXIT\nexit ' + str(test_exit)],
                    env={**os.environ, 'PATH': str(root) + os.pathsep + os.environ['PATH'],
                         'PREVIEW_PLATFORM': 'ios', 'PREVIEW_SCENARIO': 'safari', 'PREVIEW_SIMULATOR': 'fixture',
                         'PREVIEW_OUTPUT': str(root), 'PREVIEW_TRACE': str(root / 'trace'),
                         'PREVIEW_RESTORE_EXIT': str(restore_exit)}, capture_output=True, text=True, timeout=5)
                self.assertEqual(result.returncode, expected, result.stderr)
                self.assertIn('preview_safari.py restore --simulator fixture', (root / 'trace').read_text())
                self.assertFalse((root / 'Preview.xcresult').exists())

    def test_manual_dispatch_defaults_to_daily_and_keeps_both_explicit(self):
        scenario = re.search(r'\n      scenario:\n(.*?)(?=\n      \w+:)', self.source, re.S)
        self.assertIsNotNone(scenario)
        self.assertRegex(scenario[1], r'(?m)^        default: daily$')
        choices = re.search(r'(?m)^        options: \[(.+)\]$', scenario[1])
        self.assertIsNotNone(choices)
        self.assertIn('both', [choice.strip() for choice in choices[1].split(',')])
        self.assertIn('meeting', [choice.strip() for choice in choices[1].split(',')])
        self.assertEqual({name for _, name in CASES}, {choice.strip() for choice in choices[1].split(',')})

    def test_contacts_grant_is_scoped_to_disposable_ios_integrations(self):
        step = re.search(
            r'- name: Prepare disposable Simulator contacts\n(.*?)        run: \|\n(.*?)(?=\n      - )',
            self.source, re.S,
        )
        self.assertIsNotNone(step)
        self.assertIn("if: matrix.platform == 'ios' && inputs.scenario == 'integrations'", step[1])
        self.assertIn('PREVIEW_CURRENT_APP: ' + '$' + '{{ steps.hydrate.outputs.app }}', step[1])
        self.assertEqual(step[2].strip().splitlines()[0].strip(),
                         'xcrun simctl install "$PREVIEW_SIMULATOR" "$PREVIEW_CURRENT_APP"')
        grant = 'xcrun simctl privacy "$PREVIEW_SIMULATOR" grant contacts app.doompile'
        self.assertEqual(step[2].strip().splitlines()[-1].strip(), grant)
        self.assertEqual(self.source.count('grant contacts'), 1)
        self.assertIn('app.resetAuthorizationStatus(for: .contacts)',
                      (WORKFLOW.parents[2] / 'apps/native/PreviewTests.swift').read_text())

    def test_meeting_microphone_setup_installs_validated_app_and_propagates_grant_failure(self):
        step = re.search(
            r'- name: Prepare microphone for meeting preview\n(.*?)        run: \|\n(.*?)(?=\n      - )',
            self.source, re.S,
        )
        self.assertIsNotNone(step)
        self.assertIn("if: matrix.platform == 'ios' && inputs.scenario == 'meeting'", step[1])
        self.assertIn('PREVIEW_CURRENT_APP: ${{ steps.hydrate.outputs.app }}', step[1])
        self.assertLess(step.start(), self.source.index('- name: Exercise selected native UI without compiling'))
        script = textwrap.dedent(step[2])
        for grant_result in (0, 23):
            with self.subTest(grant_result=grant_result), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                executable = root / 'xcrun'
                executable.write_text(
                    '#!/usr/bin/env python3\nimport json, os, sys\n'
                    'with open(os.environ["PREVIEW_XCRUN_TRACE"], "a") as output:\n'
                    ' output.write(json.dumps(sys.argv[1:]) + "\\n")\n'
                    'if "privacy" in sys.argv: sys.exit(int(os.environ["PREVIEW_GRANT_RESULT"]))\n'
                )
                executable.chmod(0o755)
                trace = root / 'trace.jsonl'
                result = subprocess.run(
                    ['bash', '-e', '-c', script], capture_output=True, text=True,
                    env={**os.environ, 'PATH': str(root) + os.pathsep + os.environ['PATH'],
                         'PREVIEW_XCRUN_TRACE': str(trace), 'PREVIEW_GRANT_RESULT': str(grant_result),
                         'PREVIEW_SIMULATOR': 'selected-simulator', 'RUNNER_TEMP': directory,
                         'PREVIEW_CURRENT_APP': '/validated shell/Doompile.app'},
                )
                self.assertEqual(result.returncode, grant_result, result.stderr)
                expected = [
                    ['simctl', 'install', 'selected-simulator', '/validated shell/Doompile.app'],
                    ['simctl', 'privacy', 'selected-simulator', 'grant', 'microphone', 'app.doompile'],
                ]
                if grant_result == 0:
                    expected.append(['swiftc', '-swift-version', '5', '-parse-as-library',
                                     'apps/native/AudioRecordingStore.swift', 'scripts/preview-upload.swift',
                                     '-o', str(root / 'preview-upload')])
                self.assertEqual([json.loads(line) for line in trace.read_text().splitlines()], expected)

    def test_safari_setup_installs_the_hydrated_app_and_exports_only_metadata(self):
        step = re.search(
            r'- name: Install current app for Safari preview\n(.*?)        run: \|\n(.*?)(?=\n      - )',
            self.source, re.S,
        )
        self.assertIsNotNone(step)
        self.assertIn("if: matrix.platform == 'ios' && (inputs.scenario == 'safari' || inputs.scenario == 'safari-recovery')", step[1])
        self.assertIn('PREVIEW_CURRENT_APP: ${{ steps.hydrate.outputs.app }}', step[1])
        self.assertGreater(step.start(), self.source.index('- name: Wait for preview destination'))
        self.assertLess(step.start(), self.source.index('- name: Exercise selected native UI without compiling'))
        script = textwrap.dedent(step[2])
        for failure, mismatch in ((None, False), ('install', False), ('get_app_container', False), (None, True)):
            with self.subTest(failure=failure, mismatch=mismatch), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                source, installed, output = root / 'hydrated app', root / 'installed app', root / 'output'
                output.mkdir()
                host = {'CFBundleIdentifier': 'app.doompile', 'CFBundleVersion': '1',
                        'CFBundleShortVersionString': '2.0', 'DoompileBuildCommit': 'preview-shell',
                        'NeverExportThis': 'sensitive-sentinel'}
                extension = {**host, 'CFBundleIdentifier': 'app.doompile.safari',
                             'NSExtension': {'NSExtensionPointIdentifier': 'com.apple.Safari.web-extension',
                                            'NSExtensionPrincipalClass': 'DoompileGigaSearch.SafariWebExtensionHandler'}}
                for app in (source, installed):
                    plugin = app / 'PlugIns/DoompileGigaSearch.appex'
                    plugin.mkdir(parents=True)
                    (app / 'Info.plist').write_bytes(plistlib.dumps(host))
                    (plugin / 'Info.plist').write_bytes(plistlib.dumps(extension))
                if mismatch:
                    bad = {**extension, 'CFBundleIdentifier': 'app.unrelated.extension'}
                    (installed / 'PlugIns/DoompileGigaSearch.appex/Info.plist').write_bytes(plistlib.dumps(bad))
                executable = root / 'xcrun'
                executable.write_text(
                    '#!/usr/bin/env python3\nimport json, os, sys\n'
                    'with open(os.environ["PREVIEW_XCRUN_TRACE"], "a") as output:\n'
                    ' output.write(json.dumps(sys.argv[1:]) + "\\n")\n'
                    'if sys.argv[2] == os.environ.get("PREVIEW_XCRUN_FAILURE"): sys.exit(23)\n'
                    'if sys.argv[2] == "get_app_container": print(os.environ["PREVIEW_FIXTURE_INSTALLED_APP"])\n'
                )
                executable.chmod(0o755)
                trace = root / 'trace.jsonl'
                result = subprocess.run(['bash', '-e', '-c', script], capture_output=True, text=True,
                    env={**os.environ, 'PATH': str(root) + os.pathsep + os.environ['PATH'],
                         'PREVIEW_SIMULATOR': 'selected-simulator', 'PREVIEW_CURRENT_APP': str(source),
                         'PREVIEW_OUTPUT': str(output), 'PREVIEW_FIXTURE_INSTALLED_APP': str(installed),
                         'PREVIEW_XCRUN_TRACE': str(trace), 'PREVIEW_XCRUN_FAILURE': failure or ''})
                calls = [json.loads(line) for line in trace.read_text().splitlines()]
                expected = [['simctl', 'install', 'selected-simulator', str(source)]]
                if failure != 'install':
                    expected.append(['simctl', 'get_app_container', 'selected-simulator', 'app.doompile', 'app'])
                self.assertEqual(calls, expected)
                evidence = output / 'safari-installation.json'
                if failure:
                    self.assertEqual(result.returncode, 23, result.stderr)
                    self.assertFalse(evidence.exists())
                else:
                    self.assertEqual(result.returncode, 1 if mismatch else 0, result.stderr)
                    metadata = json.loads(evidence.read_text())
                    self.assertEqual(metadata['verified'], not mismatch)
                    self.assertEqual(metadata['matchesHydratedAppMetadata'], not mismatch)
                    self.assertTrue(metadata['installedContainerFound'])
                    self.assertTrue(metadata['extensionBundleFound'])
                    self.assertNotIn('sensitive-sentinel', evidence.read_text())
                    # The default evidence upload already includes every JSON
                    # file at this exact PREVIEW_OUTPUT root.
                    self.assertIn('${{ env.PREVIEW_OUTPUT }}/*.json', self.source)

    def test_unsupported_task_targets_fail_before_native_cache_access(self):
        self.assertLess(self.guard_position, self.source.index('- uses: actions/cache/restore@'))
        for requested, actual in (('macos', 'macos'), ('both', 'ios'),
                                  ('both', 'macos'), ('ios', 'macos')):
            with self.subTest(requested=requested, actual=actual):
                result = self.check_options(requested, actual, 'task')
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('The task scenario requires platform ios.', result.stderr)

    def test_ios_only_scenarios_reject_other_platforms_before_native_cache_access(self):
        self.assertLess(self.guard_position, self.source.index('- uses: actions/cache/restore@'))
        for scenario in ('keyboard', 'gestures', 'history', 'share', 'safari', 'safari-recovery'):
            for requested, actual in (('macos', 'macos'), ('both', 'ios'), ('both', 'macos'), ('ios', 'macos')):
                with self.subTest(scenario=scenario, requested=requested, actual=actual):
                    result = self.check_options(requested, actual, scenario)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(f'The {scenario} scenario requires platform ios.', result.stderr)

    def test_independent_scenarios_have_non_cancelling_slots(self):
        concurrency = re.search(r'\nconcurrency:\n(.*?)(?=\njobs:)', self.source, re.S)
        self.assertIsNotNone(concurrency)
        self.assertIn('cancel-in-progress: false', concurrency[1])
        group = re.search(r'  group: (.+)', concurrency[1])[1]
        self.assertIn('${{ github.ref }}', group)
        self.assertIn('${{ inputs.platform }}', group)
        both = group.replace('${{ inputs.scenario }}', 'both')
        task = group.replace('${{ inputs.scenario }}', 'task')
        self.assertNotEqual(both, task)

    def test_each_surface_runs_only_its_requested_scenarios(self):
        for (platform, scenario), methods in CASES.items():
            with self.subTest(platform=platform, scenario=scenario):
                result = subprocess.run(
                    ['bash', '-e', '-c', self.selection + '\nprintf "%s\\n" "${filters[@]}"'],
                    env={**os.environ, 'PREVIEW_PLATFORM': platform, 'PREVIEW_SCENARIO': scenario},
                    capture_output=True, text=True, check=True,
                )
                self.assertEqual(result.stdout.splitlines(), [
                    '-only-testing:DoompileUITests/PreviewTests/' + method for method in methods
                ])

    def test_unknown_scenario_never_launches_an_unfiltered_xctest(self):
        result = subprocess.run(
            ['bash', '-e', '-c', self.selection],
            env={**os.environ, 'PREVIEW_PLATFORM': 'ios', 'PREVIEW_SCENARIO': 'unknown'},
            capture_output=True, text=True,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('No native preview selected', result.stderr)

    def check_summary(self, platform, scenario, summary):
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory) / 'tests.json').write_text(json.dumps(summary))
            return subprocess.run(
                ['bash', '-e', '-c', self.result_guard],
                env={**os.environ, 'PREVIEW_PLATFORM': platform, 'PREVIEW_SCENARIO': scenario,
                     'PREVIEW_OUTPUT': directory},
                capture_output=True, text=True,
            )

    def test_all_selected_tests_must_pass(self):
        for (platform, scenario), methods in CASES.items():
            with self.subTest(platform=platform, scenario=scenario):
                count = len(methods)
                result = self.check_summary(platform, scenario, {
                    'passedTests': count, 'totalTestCount': count,
                })
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_missing_failed_or_extra_results_cannot_seal_the_preview(self):
        for (platform, scenario), methods in CASES.items():
            count = len(methods)
            for summary in (
                {'passedTests': count - 1, 'totalTestCount': count},
                {'passedTests': count, 'totalTestCount': count + 1},
                {'totalTestCount': count},
                {'passedTests': count},
            ):
                with self.subTest(platform=platform, scenario=scenario, summary=summary):
                    result = self.check_summary(platform, scenario, summary)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(f'Expected {count} passed preview tests', result.stderr)


if __name__ == '__main__':
    unittest.main()
