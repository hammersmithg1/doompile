"""Contracts with actions/cache's path-dependent cache version."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import textwrap
import unittest


WORKFLOW = Path(__file__).resolve().parents[1] / '.github/workflows/native-preview.yml'


class RunnerRefreshWorkflowTests(unittest.TestCase):
    def test_seed_uses_the_saved_path_then_moves_before_refresh(self):
        source = WORKFLOW.read_text()
        restore = re.search(
            r'- uses: actions/cache/restore@[^\n]+\n        id: runner_seed\n(.*?)(?=\n      - )',
            source, re.S,
        )
        self.assertIsNotNone(restore)
        # Changing this path changes actions/cache's VERSION, even for the
        # exact same key, and would discard all existing verified shells.
        self.assertIn('path: ${{ env.PREVIEW_CACHE }}', restore[1])
        self.assertNotIn('path: ${{ env.PREVIEW_RUNNER_SEED }}', restore[1])
        self.assertIn('key: ${{ inputs.runner_seed_storage_key || inputs.runner_seed_key }}', restore[1])
        self.assertNotIn('restore-keys:', restore[1])
        self.assertIn('PREVIEW_RUNNER_SEED_KEY: ${{ inputs.runner_seed_key }}', source)
        self.assertIn('PREVIEW_RUNNER_SEED_STORAGE_KEY: ${{ inputs.runner_seed_storage_key }}', source)
        move = source.index('mv "$PREVIEW_CACHE" "$PREVIEW_RUNNER_SEED"')
        refresh = source.index('python3 .agents/ci/preview_runner.py refresh')
        self.assertLess(move, refresh)
        self.assertIn('test "$RUNNER_SEED_HIT" = true', source[:move])
        self.assertIn('test ! -e "$PREVIEW_RUNNER_SEED"', source[:move])

    def test_storage_alias_cannot_select_another_semantic_shell_identity(self):
        source = WORKFLOW.read_text()
        refresh = re.search(
            r'- name: Rebuild only the XCTest runner against the verified app\n(.*?)(?=\n      - )',
            source, re.S,
        )
        self.assertIsNotNone(refresh)
        preflight = re.search(r"python3 - <<'PY'\n(.*?)\n          PY", refresh[1], re.S)
        self.assertIsNotNone(preflight)
        script = textwrap.dedent(preflight[1])
        self.assertLess(refresh[1].index("python3 - <<'PY'"), refresh[1].index('mv "$PREVIEW_CACHE"'))
        self.assertIn('python3 .agents/ci/preview_runner.py refresh "$PREVIEW_PLATFORM"', refresh[1])
        self.assertNotIn('PREVIEW_RUNNER_SEED_KEY=', refresh[1])
        identity = {'schema': 1, 'kind': 'doompile-native-preview-shell', 'platform': 'ios'}
        key = hashlib.sha256(json.dumps(identity, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        cases = [
            ({'key': key, 'identity': identity}, key, 0),
            ({'key': key, 'identity': identity}, 'f' * 64, 1),
            ({'key': key, 'identity': {**identity, 'platform': 'macos'}}, key, 1),
            ({'key': key, 'identity': None}, key, 1),
        ]
        with tempfile.TemporaryDirectory() as directory:
            manifest = Path(directory) / 'manifest.json'
            for metadata, selected, status in cases:
                with self.subTest(metadata=metadata, selected=selected):
                    manifest.write_text(json.dumps(metadata))
                    result = subprocess.run(
                        ['python3', '-c', script], capture_output=True, text=True,
                        env={**os.environ, 'PREVIEW_CACHE': directory,
                             'PREVIEW_RUNNER_SEED_KEY': selected,
                             'PREVIEW_RUNNER_SEED_STORAGE_KEY': 'b' * 64},
                    )
                    self.assertEqual(result.returncode, status, result.stderr)
                    if status:
                        self.assertIn('explicitly selected shell identity', result.stderr)

    def test_cache_save_uses_a_stable_validated_identity_after_normalization(self):
        source = WORKFLOW.read_text()
        normalization = source.index('- name: Normalize generated native inputs')
        fingerprint = source.index('- name: Identify native inputs')
        self.assertLess(normalization, fingerprint)
        self.assertLess(fingerprint, source.index('- uses: actions/cache/restore@'))
        self.assertIn('python3 .agents/ci/normalize_preview_inputs.py "$PREVIEW_PLATFORM" > "$PREVIEW_OUTPUT/input-normalization.json"', source)
        guard = re.search(
            r'- name: Verify native inputs stayed stable\n(.*?)        run: \|\n(.*?)(?=\n      - )',
            source, re.S,
        )
        self.assertIsNotNone(guard)
        self.assertIn('PREVIEW_INITIAL_CACHE_KEY: ${{ steps.fingerprint.outputs.key }}', guard[1])
        self.assertIn('PREVIEW_VALIDATED_CACHE_KEY: ${{ steps.hydrate.outputs.cache_key }}', guard[1])
        self.assertLess(source.index('id: hydrate'), guard.start())
        save = re.search(r'- uses: actions/cache/save@[^\n]+\n(.*?)(?=\n      - )', source, re.S)
        self.assertIsNotNone(save)
        self.assertLess(guard.start(), save.start())
        self.assertIn('key: ${{ steps.hydrate.outputs.cache_key }}', save[1])
        self.assertNotIn('steps.fingerprint.outputs.key', save[1])
        for initial, validated, status in (('a' * 64, 'a' * 64, 0),
                                           ('a' * 64, 'b' * 64, 1),
                                           ('', '', 1), ('a' * 64, '', 1)):
            with self.subTest(initial=initial, validated=validated):
                result = subprocess.run(
                    ['bash', '-e', '-c', textwrap.dedent(guard[2])], capture_output=True, text=True,
                    env={**os.environ, 'PREVIEW_INITIAL_CACHE_KEY': initial,
                         'PREVIEW_VALIDATED_CACHE_KEY': validated},
                )
                self.assertEqual(result.returncode, status, result.stderr)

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
