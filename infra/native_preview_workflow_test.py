"""Execute preview workflow selection and result guards without Xcode."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import textwrap
import unittest


WORKFLOW = Path(__file__).resolve().parents[1] / '.github/workflows/native-preview.yml'
CASES = {
    ('ios', 'daily'): ['testDailyPreview'],
    ('ios', 'both'): ['testDailyPreview', 'testEditorPreview'],
    ('ios', 'editor'): ['testEditorPreview'],
    ('ios', 'navigation'): ['testNavigationPreview'],
    ('ios', 'task'): ['testNativeTaskInputPreview'],
    ('macos', 'daily'): ['testDailyPreview'],
    ('macos', 'both'): ['testDailyPreview', 'testEditorPreview'],
    ('macos', 'editor'): ['testEditorPreview'],
    ('macos', 'navigation'): ['testNavigationPreview'],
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
        cls.result_guard = script[script.index('python3 - "$PREVIEW_OUTPUT/tests.json"'):]
        options = re.search(
            r'- name: Validate preview options\n        run: \|\n(.*?)(?=\n      - )',
            cls.source, re.S,
        )
        if options is None:
            raise AssertionError('The early preview option guard is missing')
        cls.option_guard = textwrap.dedent(options[1])
        cls.guard_position = options.start()

    def check_options(self, requested_platform, platform, scenario):
        return subprocess.run(
            ['bash', '-e', '-c', self.option_guard],
            env={**os.environ, 'PREVIEW_REQUESTED_PLATFORM': requested_platform,
                 'PREVIEW_PLATFORM': platform, 'PREVIEW_SCENARIO': scenario,
                 'PREVIEW_RUNNER_SEED_KEY': '', 'PREVIEW_SEED_RUN': ''},
            capture_output=True, text=True,
        )

    def test_supported_scenarios_pass_the_early_guard(self):
        for platform, scenario in CASES:
            with self.subTest(platform=platform, scenario=scenario):
                result = self.check_options(platform, platform, scenario)
                self.assertEqual(result.returncode, 0, result.stderr)
        for platform in ('ios', 'macos'):
            for scenario in ('daily', 'both'):
                with self.subTest(requested='both', platform=platform, scenario=scenario):
                    result = self.check_options('both', platform, scenario)
                    self.assertEqual(result.returncode, 0, result.stderr)

    def test_manual_dispatch_defaults_to_daily_and_keeps_both_explicit(self):
        scenario = re.search(r'\n      scenario:\n(.*?)(?=\n      \w+:)', self.source, re.S)
        self.assertIsNotNone(scenario)
        self.assertRegex(scenario[1], r'(?m)^        default: daily$')
        choices = re.search(r'(?m)^        options: \[(.+)\]$', scenario[1])
        self.assertIsNotNone(choices)
        self.assertIn('both', [choice.strip() for choice in choices[1].split(',')])

    def test_unsupported_task_targets_fail_before_native_cache_access(self):
        self.assertLess(self.guard_position, self.source.index('- uses: actions/cache/restore@v4'))
        for requested, actual in (('macos', 'macos'), ('both', 'ios'),
                                  ('both', 'macos'), ('ios', 'macos')):
            with self.subTest(requested=requested, actual=actual):
                result = self.check_options(requested, actual, 'task')
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('The task scenario requires platform ios.', result.stderr)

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
