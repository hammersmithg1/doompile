"""Contracts with actions/cache's path-dependent cache version."""
from pathlib import Path
import re
import unittest


WORKFLOW = Path(__file__).resolve().parents[1] / '.github/workflows/native-preview.yml'


class RunnerRefreshWorkflowTests(unittest.TestCase):
    def test_seed_uses_the_saved_path_then_moves_before_refresh(self):
        source = WORKFLOW.read_text()
        restore = re.search(
            r'- uses: actions/cache/restore@v4\n        id: runner_seed\n(.*?)(?=\n      - )',
            source, re.S,
        )
        self.assertIsNotNone(restore)
        # Changing this path changes actions/cache's VERSION, even for the
        # exact same key, and would discard all existing verified shells.
        self.assertIn('path: ${{ env.PREVIEW_CACHE }}', restore[1])
        self.assertNotIn('path: ${{ env.PREVIEW_RUNNER_SEED }}', restore[1])
        move = source.index('mv "$PREVIEW_CACHE" "$PREVIEW_RUNNER_SEED"')
        refresh = source.index('python3 .agents/ci/preview_runner.py refresh')
        self.assertLess(move, refresh)
        self.assertIn('test "$RUNNER_SEED_HIT" = true', source[:move])
        self.assertIn('test ! -e "$PREVIEW_RUNNER_SEED"', source[:move])

    def test_explicit_refresh_never_falls_back_to_a_full_app_build(self):
        source = WORKFLOW.read_text()
        cold = re.search(
            r'- name: Build native shell and preview driver on cache miss\n(.*?)(?=\n      - )',
            source, re.S,
        )
        self.assertIsNotNone(cold)
        self.assertIn("inputs.runner_seed_key == ''", cold[1])


if __name__ == '__main__':
    unittest.main()
