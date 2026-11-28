import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('preview_cli', Path(__file__).resolve().parents[1] / 'scripts/native-preview.py')
cli = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cli)


class PreviewCLITests(unittest.TestCase):
    @patch.object(cli, 'gh_json')
    def test_collection_rejects_unrelated_workflows(self, gh):
        gh.side_effect = [{'nameWithOwner': 'owner/repo'}, {'path': '.github/workflows/web.yml'}]
        with self.assertRaisesRegex(ValueError, 'not a Native preview'):
            cli.require_preview_run(123)

    @patch.object(cli, 'gh_json')
    def test_collection_accepts_preview_workflow(self, gh):
        gh.side_effect = [{'nameWithOwner': 'owner/repo'}, {'path': '.github/workflows/native-preview.yml'}]
        cli.require_preview_run(123)

    def test_timing_ignores_skipped_steps(self):
        self.assertIsNone(cli.elapsed('0001-01-01T00:00:00Z', '0001-01-01T00:00:00Z'))
        self.assertEqual(cli.elapsed('2026-11-28T10:00:00Z', '2026-11-28T10:01:23Z'), 83)


if __name__ == '__main__':
    unittest.main()
