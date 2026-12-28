from contextlib import redirect_stdout
import importlib.util
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('preview_cli', Path(__file__).resolve().parents[1] / 'scripts/native-preview.py')
cli = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cli)


class PreviewCLITests(unittest.TestCase):
    @staticmethod
    def artifact(name, *, expired=False):
        return {'name': name, 'expired': expired}

    @staticmethod
    def write_download(command, **_kwargs):
        destination = Path(command[command.index('--dir') + 1])
        destination.mkdir(parents=True)
        (destination / 'test.log').write_text('downloaded preview log')
        captures = destination / 'captures'
        captures.mkdir()
        (captures / 'manifest.json').write_text('{}')
        (captures / 'frame.png').write_bytes(b'capture fixture')
        if command[command.index('--name') + 1] == 'native-preview-ios':
            (destination / 'diagnostics').mkdir()
        return subprocess.CompletedProcess(command, 0)

    def test_default_scenario_is_daily_and_explicit_both_is_preserved(self):
        cases = [
            ([], 'both', 'daily'),
            (['--platform', 'ios'], 'ios', 'daily'),
            (['--platform', 'ios', '--scenario', 'both'], 'ios', 'both'),
            (['--scenario', 'meeting'], 'both', 'meeting'),
            (['--scenario', 'context'], 'both', 'context'),
            (['--scenario', 'agenda'], 'both', 'agenda'),
            (['--scenario', 'library'], 'both', 'library'),
            (['--scenario', 'links'], 'both', 'links'),
            (['--scenario', 'photo'], 'both', 'photo'),
            (['--platform', 'macos', '--scenario', 'meeting'], 'macos', 'meeting'),
            (['--platform', 'ios', '--scenario', 'history'], 'ios', 'history'),
            (['--platform', 'ios', '--scenario', 'keyboard'], 'ios', 'keyboard'),
            (['--platform', 'ios', '--scenario', 'gestures'], 'ios', 'gestures'),
            (['--platform', 'ios', '--scenario', 'share'], 'ios', 'share'),
            (['--platform', 'ios', '--scenario', 'safari'], 'ios', 'safari'),
            (['--platform', 'ios', '--scenario', 'safari-recovery'], 'ios', 'safari-recovery'),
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
                    seed_run=None, export_shell=False, runner_seed_key=None, runner_seed_storage_key=None, fresh=False,
                )

    def test_task_scenario_requires_ios(self):
        cli.validate_scenario_options('ios', 'task')
        cli.validate_scenario_options('ios', 'safari')
        cli.validate_scenario_options('ios', 'safari-recovery')
        for platform in ('both', 'ios', 'macos'):
            for scenario in ('both', 'daily', 'editor', 'navigation', 'agents', 'meeting', 'context', 'agenda', 'library', 'links', 'photo'):
                cli.validate_scenario_options(platform, scenario)

    @patch.object(cli, 'output')
    @patch.object(cli, 'gh_json')
    def test_unsupported_task_scenario_stops_before_any_external_call(self, gh, output):
        for platform in ('both', 'macos'):
            for scenario in ('task', 'keyboard', 'gestures', 'history', 'share', 'safari', 'safari-recovery'):
                with self.subTest(platform=platform, scenario=scenario), self.assertRaisesRegex(ValueError, '--platform ios'):
                    cli.dispatch('main', platform, scenario)
        gh.assert_not_called()
        output.assert_not_called()

    def test_runner_refresh_requires_exact_single_platform_key(self):
        cli.validate_seed_options('ios', None, 'a' * 64)
        for platform, seed, key in [('both', None, 'a' * 64), ('ios', 123, 'a' * 64),
                                    ('ios', None, '../cache'), ('ios', None, 'A' * 64)]:
            with self.subTest(platform=platform, seed=seed, key=key), self.assertRaises(ValueError):
                cli.validate_seed_options(platform, seed, key)

    @patch.object(cli, 'output')
    @patch.object(cli, 'gh_json')
    def test_legacy_storage_locator_never_replaces_the_verified_seed(self, gh, output):
        cli.validate_seed_options('ios', None, 'a' * 64, 'b' * 64)
        for platform, seed, identity, storage in [
            ('ios', None, None, 'b' * 64), ('ios', None, 'a' * 64, '../cache'),
            ('ios', None, 'a' * 64, 'B' * 64), ('both', None, 'a' * 64, 'b' * 64),
            ('ios', 123, 'a' * 64, 'b' * 64),
        ]:
            with self.subTest(platform=platform, storage=storage), self.assertRaises(ValueError):
                cli.dispatch('review', platform, 'daily', seed_run=seed,
                             runner_seed_key=identity, runner_seed_storage_key=storage)
        gh.assert_not_called()
        output.assert_not_called()

    def test_cli_passes_storage_locator_alongside_exact_seed(self):
        with patch.object(sys, 'argv', [
            'native-preview.py', '--ref', 'review', '--no-wait', '--platform', 'ios',
            '--runner-seed-key', 'a' * 64, '--runner-seed-storage-key', 'b' * 64,
        ]), patch.object(cli, 'dispatch', return_value=123) as dispatch, \
                patch.object(cli, 'require_preview_run', return_value='owner/repo'), \
                patch.object(cli, 'gh_json', return_value={'url': 'https://example.invalid/run/123', 'status': 'completed'}), \
                redirect_stdout(io.StringIO()):
            self.assertEqual(cli.main(), 0)
        dispatch.assert_called_once_with('review', 'ios', 'daily', seed_run=None,
                                         export_shell=False, runner_seed_key='a' * 64,
                                         runner_seed_storage_key='b' * 64, fresh=False)

    @patch.object(cli, 'gh_json')
    def test_collection_rejects_unrelated_workflows(self, gh):
        gh.side_effect = [{'nameWithOwner': 'owner/repo'}, {'path': '.github/workflows/web.yml'}]
        with self.assertRaisesRegex(ValueError, 'not a Native preview'):
            cli.require_preview_run(123)

    @patch.object(cli, 'gh_json')
    def test_collection_accepts_preview_workflow(self, gh):
        gh.side_effect = [{'nameWithOwner': 'owner/repo'}, {'path': '.github/workflows/native-preview.yml'}]
        cli.require_preview_run(123)

    @patch.object(cli, 'gh_json')
    def test_reuse_exact_source_and_surface_requires_complete_available_evidence(self, gh):
        args = ('owner/repo', 'work/name', 'a' * 40, 'both', 'library')
        selected = dict(id=45, run_attempt=1, head_sha=args[2], head_branch=args[1],
                        head_repository=dict(full_name=args[0]), event='workflow_dispatch',
                        display_title='Native preview · both · library · abc123',
                        status='completed', conclusion='success')
        artifacts = [self.artifact('native-preview-evidence-' + platform) for platform in ('ios', 'macos')]
        def response(*runs, files=artifacts):
            gh.side_effect = [dict(workflow_runs=list(runs)), dict(total_count=len(files), artifacts=files)]
            return cli.reusable_preview(*args)
        self.assertEqual(response(selected), 45)
        for state in ['in_progress', 'queued']:
            self.assertEqual(response(dict(selected, id=48, status=state), selected), 48)
        for changes in [dict(head_sha='b' * 40), dict(head_branch='main'), dict(head_repository={'full_name':'fork/repo'}),
                        dict(event='push'), dict(display_title='Native preview · ios · library · abc123'),
                        dict(display_title='Native preview · both · daily · abc123')]:
            self.assertIsNone(response(dict(selected, **changes)))
        for changes in [dict(conclusion='failure'), dict(run_attempt=2), dict(conclusion='cancelled')]:
            self.assertIsNone(response(dict(selected, **changes), selected))
        self.assertIsNone(response(selected, files=artifacts[:1]))
        self.assertIsNone(response(selected, files=[artifacts[0], dict(artifacts[1], expired=True)]))

    @patch.object(cli, 'reusable_preview', return_value=45)
    @patch.object(cli.subprocess, 'run')
    @patch.object(cli, 'output', side_effect=['', 'a' * 40])
    @patch.object(cli, 'gh_json', side_effect=[{'nameWithOwner':'owner/repo'}, {'sha':'a' * 40}])
    def test_duplicate_preview_never_dispatches_again(self, _gh, _output, execute, _existing):
        with redirect_stdout(io.StringIO()):
            self.assertEqual(cli.dispatch('work/name', 'ios', 'task'), 45)
        execute.assert_not_called()

    def test_timing_ignores_skipped_steps(self):
        self.assertIsNone(cli.elapsed('0001-01-01T00:00:00Z', '0001-01-01T00:00:00Z'))
        self.assertEqual(cli.elapsed('2026-11-28T10:00:00Z', '2026-11-28T10:01:23Z'), 83)

    def test_selects_light_default_explicit_full_and_legacy_fallback(self):
        light = self.artifact('native-preview-evidence-ios')
        full = self.artifact('native-preview-ios')
        cases = [
            ([full, light], False, light),
            ([full, light], True, full),
            ([full], False, full),
            ([self.artifact(light['name'], expired=True), full], False, full),
        ]
        for artifacts, full_diagnostics, expected in cases:
            with self.subTest(artifacts=artifacts, full_diagnostics=full_diagnostics):
                self.assertEqual(cli.select_preview_artifact(
                    artifacts, 'ios', full_diagnostics=full_diagnostics), expected)

    def test_missing_expired_or_ambiguous_artifacts_fail(self):
        light = self.artifact('native-preview-evidence-ios')
        full = self.artifact('native-preview-ios')
        for artifacts, full_diagnostics in [
            ([], False), ([self.artifact(full['name'], expired=True)], False),
            ([light], True), ([light, light, full], False),
            ([self.artifact('native-preview-shell-ios-1')], False),
        ]:
            with self.subTest(artifacts=artifacts, full_diagnostics=full_diagnostics), self.assertRaises(ValueError):
                cli.select_preview_artifact(artifacts, 'ios', full_diagnostics=full_diagnostics)

    @patch.object(cli, 'gh_json')
    def test_artifact_listing_reads_all_pages_before_legacy_fallback(self, gh):
        gh.side_effect = [
            {'total_count': 2, 'artifacts': [self.artifact('native-preview-ios')]},
            {'total_count': 2, 'artifacts': [self.artifact('native-preview-evidence-ios')]},
        ]
        artifacts = cli.preview_artifacts('owner/repo', 123)
        self.assertEqual(cli.select_preview_artifact(artifacts, 'ios')['name'], 'native-preview-evidence-ios')
        self.assertIn('page=2', gh.call_args.args[1])

    @patch.object(cli.subprocess, 'run')
    @patch.object(cli, 'gh_json')
    @patch.object(cli, 'require_preview_run', return_value='owner/repo')
    def test_collection_supports_mixed_new_and_legacy_platforms(self, _identity, gh, command):
        command.side_effect = self.write_download
        gh.side_effect = [
            {'conclusion': 'failure'},
            {'jobs': [{'name': 'Preview ios', 'conclusion': 'success'},
                      {'name': 'Preview macos', 'conclusion': 'failure'}]},
            {'total_count': 3, 'artifacts': [self.artifact('native-preview-evidence-ios'),
                                          self.artifact('native-preview-ios'),
                                          self.artifact('native-preview-macos')]},
        ]
        with tempfile.TemporaryDirectory() as directory, redirect_stdout(io.StringIO()):
            self.assertFalse(cli.collect(123, Path(directory)))
            selected = [call.args[0][call.args[0].index('--name') + 1] for call in command.call_args_list]
            self.assertEqual(selected, ['native-preview-evidence-ios', 'native-preview-macos'])
            for platform in ('ios', 'macos'):
                self.assertTrue((Path(directory) / f'native-preview-{platform}/captures/frame.png').is_file())
            self.assertFalse((Path(directory) / 'native-preview-evidence-ios').exists())

    @patch.object(cli.subprocess, 'run')
    @patch.object(cli, 'gh_json')
    @patch.object(cli, 'require_preview_run', return_value='owner/repo')
    def test_light_download_failure_is_fatal_preserves_previous_and_never_falls_back(self, _identity, gh, command):
        command.side_effect = subprocess.CalledProcessError(1, ['gh', 'run', 'download'])
        gh.side_effect = [
            {'conclusion': 'success'},
            {'jobs': [{'name': 'Preview ios', 'conclusion': 'success'}]},
            {'total_count': 2, 'artifacts': [self.artifact('native-preview-evidence-ios'),
                                          self.artifact('native-preview-ios')]},
        ]
        with tempfile.TemporaryDirectory() as directory:
            prior = Path(directory) / 'native-preview-ios'
            prior.mkdir()
            (prior / 'test.log').write_text('prior evidence')
            with self.assertRaises(subprocess.CalledProcessError):
                cli.collect(123, Path(directory))
            self.assertEqual((prior / 'test.log').read_text(), 'prior evidence')
            self.assertEqual(command.call_count, 1)
            self.assertIn('native-preview-evidence-ios', command.call_args.args[0])
            self.assertTrue(command.call_args.kwargs['check'])
            self.assertEqual(sorted(path.name for path in Path(directory).iterdir()), ['native-preview-ios', 'workflow.json'])

    @patch.object(cli.subprocess, 'run')
    def test_full_collection_can_replace_previous_light_in_the_same_layout(self, command):
        command.side_effect = self.write_download
        with tempfile.TemporaryDirectory() as directory:
            prior = Path(directory) / 'native-preview-ios'
            prior.mkdir()
            (prior / 'stale.png').write_bytes(b'old capture')
            cli.download_preview_artifact(123, self.artifact('native-preview-ios'), Path(directory), 'ios')
            self.assertTrue((prior / 'diagnostics').is_dir())
            self.assertTrue((prior / 'captures/frame.png').is_file())
            self.assertFalse((prior / 'stale.png').exists())

    @patch.object(cli, 'collect', return_value=True)
    @patch.object(cli, 'gh_json', return_value={'url': 'https://example.invalid/run/123', 'status': 'completed'})
    @patch.object(cli, 'require_preview_run', return_value='owner/repo')
    def test_full_diagnostics_flag_reaches_existing_run_collection(self, _identity, _gh, collect):
        with tempfile.TemporaryDirectory() as directory, redirect_stdout(io.StringIO()), \
                patch.object(sys, 'argv', ['native-preview.py', '--ref', 'review', '--run', '123',
                                          '--full-diagnostics', '--output', directory]):
            self.assertEqual(cli.main(), 0)
            collect.assert_called_once_with(123, Path(directory).resolve(), full_diagnostics=True)

    @patch.object(cli.subprocess, 'run')
    @patch.object(cli, 'gh_json')
    @patch.object(cli, 'require_preview_run', return_value='owner/repo')
    def test_collection_retains_api_step_timings(self, _identity, gh, command):
        command.side_effect = self.write_download
        gh.side_effect = [
            {'conclusion': 'success', 'jobs': []},
            {'jobs': [{'name': 'Preview ios', 'conclusion': 'success',
                       'started_at': '2026-11-28T10:00:00Z', 'completed_at': '2026-11-28T10:01:23Z',
                       'steps': [{'name': 'Bundle', 'started_at': '2026-11-28T10:00:00Z',
                                  'completed_at': '2026-11-28T10:00:08Z'}]}]},
            {'total_count': 2, 'artifacts': [self.artifact('native-preview-evidence-ios'),
                                          self.artifact('native-preview-ios')]},
        ]
        with tempfile.TemporaryDirectory() as directory:
            self.assertTrue(cli.collect(123, Path(directory)))
            self.assertIn('started_at', (Path(directory) / 'workflow.json').read_text())
            self.assertIn('--name', command.call_args.args[0])
            self.assertIn('native-preview-evidence-ios', command.call_args.args[0])
            self.assertNotIn('native-preview-shell-*', command.call_args.args[0])
            self.assertTrue((Path(directory) / 'native-preview-ios/test.log').is_file())


if __name__ == '__main__':
    unittest.main()
