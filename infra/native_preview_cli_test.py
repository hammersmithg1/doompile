from contextlib import redirect_stdout
import importlib.util
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('preview_cli', Path(__file__).resolve().parents[1] / 'scripts/native-preview.py')
cli = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cli)


class PreviewCLITests(unittest.TestCase):
    def test_default_scenario_is_daily_and_explicit_both_is_preserved(self):
        cases = [
            ([], 'both', 'daily'),
            (['--platform', 'ios'], 'ios', 'daily'),
            (['--platform', 'ios', '--scenario', 'both'], 'ios', 'both'),
            (['--scenario', 'meeting'], 'both', 'meeting'),
            (['--platform', 'macos', '--scenario', 'meeting'], 'macos', 'meeting'),
        ]
        for arguments, platform, scenario in cases:
            with self.subTest(arguments=arguments), \
                    patch.object(sys, 'argv', ['native-preview.py', '--ref', 'review', '--no-wait', *arguments]), \
                    patch.object(cli, 'dispatch', return_value=123) as dispatch, \
                    patch.object(cli, 'require_preview_run', return_value='owner/repo'), \
                    patch.object(cli, 'gh_json', return_value={'url': 'https://example.invalid/run/123', 'status': 'completed'}), \
                    redirect_stdout(io.StringIO()):
                self.assertEqual(cli.main(), 0)
                dispatch.assert_called_once_with(
                    'review', platform, scenario,
                    seed_run=None, export_shell=False, runner_seed_key=None,
                )

    def test_task_scenario_requires_ios(self):
        cli.validate_scenario_options('ios', 'task')
        for platform in ('both', 'ios', 'macos'):
            for scenario in ('both', 'daily', 'editor', 'navigation', 'meeting'):
                cli.validate_scenario_options(platform, scenario)

    @patch.object(cli, 'output')
    @patch.object(cli, 'gh_json')
    def test_unsupported_task_scenario_stops_before_any_external_call(self, gh, output):
        for platform in ('both', 'macos'):
            with self.subTest(platform=platform), self.assertRaisesRegex(ValueError, '--platform ios'):
                cli.dispatch('main', platform, 'task')
        gh.assert_not_called()
        output.assert_not_called()

    def test_runner_refresh_requires_exact_single_platform_key(self):
        cli.validate_seed_options('ios', None, 'a' * 64)
        for platform, seed, key in [('both', None, 'a' * 64), ('ios', 123, 'a' * 64),
                                    ('ios', None, '../cache'), ('ios', None, 'A' * 64)]:
            with self.subTest(platform=platform, seed=seed, key=key), self.assertRaises(ValueError):
                cli.validate_seed_options(platform, seed, key)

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

    @patch.object(cli.subprocess, 'run')
    @patch.object(cli, 'gh_json')
    @patch.object(cli, 'require_preview_run', return_value='owner/repo')
    def test_collection_retains_api_step_timings(self, _identity, gh, command):
        command.return_value.returncode = 0
        gh.side_effect = [
            {'conclusion': 'success', 'jobs': []},
            {'jobs': [{'name': 'Preview ios', 'conclusion': 'success',
                       'started_at': '2026-11-28T10:00:00Z', 'completed_at': '2026-11-28T10:01:23Z',
                       'steps': [{'name': 'Bundle', 'started_at': '2026-11-28T10:00:00Z',
                                  'completed_at': '2026-11-28T10:00:08Z'}]}]},
        ]
        with tempfile.TemporaryDirectory() as directory:
            self.assertTrue(cli.collect(123, Path(directory)))
            self.assertIn('started_at', (Path(directory) / 'workflow.json').read_text())
            self.assertIn('--pattern', command.call_args.args[0])
            self.assertNotIn('native-preview-shell-*', command.call_args.args[0])


if __name__ == '__main__':
    unittest.main()
