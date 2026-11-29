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
    ('ios', 'daily'): ['testDailyPreview', 'testNativeTaskInputPreview'],
    ('ios', 'both'): ['testDailyPreview', 'testNativeTaskInputPreview', 'testEditorPreview'],
    ('ios', 'editor'): ['testEditorPreview'],
    ('ios', 'navigation'): ['testNavigationPreview'],
    ('macos', 'daily'): ['testDailyPreview'],
    ('macos', 'both'): ['testDailyPreview', 'testEditorPreview'],
    ('macos', 'editor'): ['testEditorPreview'],
    ('macos', 'navigation'): ['testNavigationPreview'],
}


class NativePreviewWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        step = re.search(
            r'- name: Exercise selected native UI without compiling\n.*?        run: \|\n(.*?)(?=\n      - )',
            WORKFLOW.read_text(), re.S,
        )
        if step is None:
            raise AssertionError('The preview exercise step is missing')
        script = textwrap.dedent(step[1])
        recording = script.index('if [ "$PREVIEW_PLATFORM" = ios ]; then\n  xcrun simctl io')
        cls.selection = script[:recording]
        cls.result_guard = script[script.index('python3 - "$PREVIEW_OUTPUT/tests.json"'):]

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
