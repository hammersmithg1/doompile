"""Small Watch archive integrity/selection contracts; no network or Xcode."""
import copy
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import textwrap
import unittest
from unittest.mock import Mock, patch
import zipfile

SPEC = importlib.util.spec_from_file_location('watch_evidence', Path(__file__).resolve().parents[1] / 'scripts/watch-evidence.py')
evidence = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(evidence)
WORKFLOW = Path(__file__).resolve().parents[1] / '.github/workflows/watch.yml'


class WatchEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.commit = 'a' * 40
        self.run = {'id': 123, 'run_attempt': 1, 'head_sha': self.commit, 'status': 'completed',
                    'conclusion': 'failure', 'event': 'workflow_dispatch', 'path': '.github/workflows/watch.yml',
                    'repository': {'id': 7}, 'head_repository': {'id': 7}}
        self.attempt = {**self.run, 'run_started_at': '2026-11-30T00:00:00Z'}
        self.summary = {'source': self.commit, 'platform': 'watchos', 'diagnosticsOnly': True,
                        'releaseProof': False, 'result': 'failed'}
        self.data = self.archive()
        self.metadata = self.artifact(self.data)

    def archive(self, *, summary=None, extras=(), omit_summary=False):
        output = io.BytesIO()
        with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_STORED) as archive:
            if not omit_summary:
                archive.writestr('Watch-Recording.json', json.dumps(self.summary if summary is None else summary))
            archive.writestr('Watch-OCR/frame.png', b'PNG-fixture-data')
            archive.writestr('Watch-Recording-attachments/manifest.json', '{}')
            archive.writestr('test.log', 'synthetic test log')
            for name, data, mode in extras:
                info = zipfile.ZipInfo(name)
                info.create_system = 3
                info.external_attr = mode << 16
                archive.writestr(info, data)
        return output.getvalue()

    def artifact(self, data):
        return {'id': 8, 'name': evidence.ARTIFACT, 'expired': False, 'size_in_bytes': len(data),
                'created_at': '2026-11-30T00:01:00Z',
                'digest': 'sha256:' + hashlib.sha256(data).hexdigest(),
                'workflow_run': {'id': 123, 'repository_id': 7, 'head_repository_id': 7, 'head_sha': self.commit}}

    def extract(self, data, metadata=None):
        path = self.root / 'fixture.zip'
        path.write_bytes(data)
        return evidence.extract(path, metadata or self.artifact(data), self.root / 'out', self.commit)

    def test_selected_source_workflow_and_artifact_identity_are_required(self):
        self.assertEqual(evidence.select_artifact(self.run, self.attempt, [self.metadata], 7, 123, self.commit), self.metadata)
        self.assertEqual(evidence.select_artifact({**self.run, 'path': '.github/workflows/web.yml'}, self.attempt, [self.metadata], 7, 123, self.commit), self.metadata)
        for field, value in [('head_sha', 'b' * 40), ('path', '.github/workflows/ios.yml'),
                             ('repository', {'id': 9}), ('head_repository', {'id': 9}), ('status', 'in_progress')]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                evidence.select_artifact({**self.run, field: value}, self.attempt, [self.metadata], 7, 123, self.commit)
        for field, value in [('id', 124), ('repository_id', 9), ('head_repository_id', 9), ('head_sha', 'b' * 40)]:
            metadata = copy.deepcopy(self.metadata)
            metadata['workflow_run'][field] = value
            with self.subTest(owner_field=field), self.assertRaises(ValueError):
                evidence.select_artifact(self.run, self.attempt, [metadata], 7, 123, self.commit)

    def test_missing_expired_ambiguous_oversized_or_digestless_light_never_selects_full(self):
        for rows in [[], [{**self.metadata, 'name': 'watch-recording-review'}],
                     [{**self.metadata, 'expired': True}], [self.metadata, self.metadata],
                     [{**self.metadata, 'size_in_bytes': evidence.MAX_ARCHIVE + 1}],
                     [{**self.metadata, 'digest': ''}]]:
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                evidence.select_artifact(self.run, self.attempt, rows, 7, 123, self.commit)

    def test_stale_previous_attempt_or_missing_provenance_timestamp_fails_closed(self):
        current = {**self.run, 'run_attempt': 2}
        attempt = {**current, 'run_started_at': '2026-11-30T00:02:00Z'}
        for selected_attempt, artifact in [
            (attempt, self.metadata),  # same run/source, but artifact is from attempt 1
            ({**attempt, 'run_started_at': None}, {**self.metadata, 'created_at': '2026-11-30T00:03:00Z'}),
            (attempt, {**self.metadata, 'created_at': None}),
            ({**attempt, 'run_attempt': 1}, {**self.metadata, 'created_at': '2026-11-30T00:03:00Z'}),
            ({**attempt, 'run_started_at': '2026-11-30T00:02:00'}, {**self.metadata, 'created_at': '2026-11-30T00:03:00Z'}),
        ]:
            with self.subTest(attempt=selected_attempt, artifact=artifact), self.assertRaises(ValueError):
                evidence.select_artifact(current, selected_attempt, [artifact], 7, 123, self.commit)
        fresh = {**self.metadata, 'created_at': '2026-11-30T00:03:00Z'}
        self.assertEqual(evidence.select_artifact(current, attempt, [fresh], 7, 123, self.commit), fresh)

    def test_rerun_filters_retained_earlier_artifacts_before_requiring_one(self):
        current = {**self.run, 'run_attempt': 2}
        attempt = {**current, 'run_started_at': '2026-11-30T00:02:00Z'}
        fresh = {**self.metadata, 'id': 9, 'created_at': attempt['run_started_at']}
        for rows in [[self.metadata, fresh], [fresh, self.metadata]]:
            with self.subTest(order=[row['id'] for row in rows]):
                self.assertEqual(evidence.select_artifact(current, attempt, rows, 7, 123, self.commit), fresh)

    def test_rerun_never_guesses_between_two_current_artifacts(self):
        current = {**self.run, 'run_attempt': 2}
        attempt = {**current, 'run_started_at': '2026-11-30T00:02:00Z'}
        fresh = {**self.metadata, 'id': 9, 'created_at': '2026-11-30T00:03:00Z'}
        newer = {**fresh, 'id': 10, 'created_at': '2026-11-30T00:04:00Z'}
        with self.assertRaisesRegex(ValueError, 'one current-attempt'):
            evidence.select_artifact(current, attempt, [self.metadata, fresh, newer], 7, 123, self.commit)

    def test_rerun_filter_keeps_timestamp_owner_source_and_digest_guards(self):
        current = {**self.run, 'run_attempt': 2}
        attempt = {**current, 'run_started_at': '2026-11-30T00:02:00Z'}
        fresh = {**self.metadata, 'id': 9, 'created_at': '2026-11-30T00:03:00Z'}
        cases = [
            [self.metadata, {**fresh, 'created_at': None}],
            [self.metadata, {**fresh, 'created_at': '2026-11-30T00:03:00'}],
            [{**self.metadata, 'created_at': None}, fresh],
            [self.metadata, {**fresh, 'digest': ''}],
        ]
        for field, value in [('id', 124), ('repository_id', 9), ('head_repository_id', 9), ('head_sha', 'b' * 40)]:
            invalid = copy.deepcopy(fresh)
            invalid['workflow_run'][field] = value
            cases.append([self.metadata, invalid])
        for rows in cases:
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                evidence.select_artifact(current, attempt, rows, 7, 123, self.commit)

    def test_extract_preserves_paths_and_discovery_failure_semantics(self):
        result = self.extract(self.data)
        self.assertTrue(result['diagnosticsOnly'])
        self.assertFalse(result['releaseProof'])
        self.assertEqual(result['producerResult'], 'failed')
        self.assertEqual((self.root/'out/Watch-OCR/frame.png').read_bytes(), b'PNG-fixture-data')
        self.assertEqual(json.loads((self.root/'out/Watch-Recording.json').read_text()), self.summary)

    def test_sha_mismatch_prevents_any_publication(self):
        damaged = bytearray(self.data)
        damaged[damaged.index(b'PNG-fixture-data')] ^= 1
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            self.extract(bytes(damaged), self.metadata)
        self.assertFalse((self.root/'out').exists())

    def test_crc_mismatch_fails_even_when_outer_sha_matches(self):
        damaged = bytearray(self.data)
        damaged[damaged.index(b'PNG-fixture-data')] ^= 1
        with self.assertRaises(zipfile.BadZipFile):
            self.extract(bytes(damaged))
        self.assertFalse((self.root/'out').exists())
        self.assertFalse(list(self.root.glob('.watch-evidence-*')))

    def test_attachment_mp4_is_preserved_with_producer_flags_and_existing_caps(self):
        name = 'Watch-Recording-attachments/CDFADAE8-recording.mp4'
        video = b'synthetic-MP4-transport-fixture\x00\x01\x02'
        data = self.archive(extras=[(name, video, stat.S_IFREG | 0o600)])
        result = self.extract(data)
        self.assertEqual((self.root/'out'/name).read_bytes(), video)
        self.assertTrue(result['diagnosticsOnly'])
        self.assertFalse(result['releaseProof'])
        self.assertEqual(evidence.MAX_ARCHIVE, 32 * 1024 ** 2)
        member = zipfile.ZipInfo(name)
        member.file_size = evidence.MAX_FILE + 1
        with self.assertRaisesRegex(ValueError, 'size bound'):
            evidence.member_path(member)

    def test_attachment_mp4_crc_damage_fails_atomically_with_matching_outer_sha(self):
        video = b'synthetic-MP4-CRC-fixture\x00\x01\x02'
        data = self.archive(extras=[('Watch-Recording-attachments/native-video.mp4', video, stat.S_IFREG | 0o600)])
        damaged = bytearray(data)
        damaged[damaged.index(video)] ^= 1
        with self.assertRaises(zipfile.BadZipFile):
            self.extract(bytes(damaged))
        self.assertFalse((self.root/'out').exists())
        self.assertFalse(list(self.root.glob('.watch-evidence-*')))

    def test_summary_source_or_diagnostic_release_claim_mismatch_fails_atomically(self):
        for summary in [{**self.summary, 'source': 'b' * 40}, {**self.summary, 'releaseProof': True},
                        {**self.summary, 'platform': 'ios'}, {**self.summary, 'diagnosticsOnly': None}]:
            with self.subTest(summary=summary), self.assertRaises(ValueError):
                self.extract(self.archive(summary=summary))
            self.assertFalse((self.root/'out').exists())

    def test_unsafe_symlink_and_raw_diagnostic_entries_are_rejected(self):
        for name, mode in [('../outside.txt', stat.S_IFREG | 0o600), ('/outside.txt', stat.S_IFREG | 0o600),
                           ('Watch-OCR/link.png', stat.S_IFLNK | 0o777),
                           ('Watch-Recording.xcresult/data', stat.S_IFREG | 0o600)]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.extract(self.archive(extras=[(name, b'bad', mode)]))
            self.assertFalse((self.root/'out').exists())

    @patch.object(evidence.subprocess, 'Popen')
    def test_download_is_pinned_and_hard_bounded_without_redirect_logging(self, popen):
        process = Mock(stdout=io.BytesIO(self.data + b'extra'))
        process.wait.return_value = 0
        process.poll.return_value = 0
        popen.return_value = process
        with self.assertRaisesRegex(ValueError, 'exceeds'):
            evidence.download('owner/project', self.metadata, self.root/'download.zip')
        self.assertLessEqual((self.root/'download.zip').stat().st_size, len(self.data))
        self.assertIn('/artifacts/8/zip', popen.call_args.args[0][-1])
        self.assertEqual(popen.call_args.kwargs['stderr'], subprocess.DEVNULL)

    @patch.object(evidence, 'download')
    @patch.object(evidence, 'gh_json')
    def test_collection_verifies_small_artifact_and_reports_failed_discovery_honestly(self, gh, download):
        gh.side_effect = [{'nameWithOwner': 'owner/project', 'id': 'R_graphql_node'},
                          {'full_name': 'owner/project', 'id': 7}, self.run, self.attempt,
                          {'artifacts': [self.metadata], 'total_count': 1}]
        download.side_effect = lambda _repo, _artifact, path: path.write_bytes(self.data)
        result = evidence.collect(123, self.commit, self.root/'out')
        self.assertTrue(result['sha256Verified'] and result['zipCRCVerified'] and result['sourceVerified'])
        self.assertTrue(result['diagnosticsOnly'])
        self.assertFalse(result['releaseProof'])
        self.assertEqual(result['runConclusion'], 'failure')
        self.assertEqual(result['artifactId'], 8)

    def test_workflow_uploads_small_evidence_before_unchanged_full_diagnostics(self):
        source = WORKFLOW.read_text()
        blocks = re.findall(r'- uses: actions/upload-artifact@[^\n]+\n(.*?)(?=\n      - |\Z)', source, re.S)
        light = next(block for block in blocks if 'name: watch-recording-evidence\n' in block)
        full = next(block for block in blocks if 'name: watch-recording-review\n' in block)
        self.assertLess(source.index(light), source.index(full))
        for path in ['Watch-OCR/**/*.png', 'Watch-OCR/**/*.json', 'Watch-OCR/**/*.txt',
                     'Watch-Recording-attachments/*.png', 'Watch-Recording-attachments/*.txt',
                     'Watch-Recording-attachments/*.mp4',
                     'Watch-Recording-attachments/manifest.json', 'Watch-Recording.json', 'test.log']:
            self.assertIn('/' + path, light)
        self.assertIn('if: always()', light)
        self.assertNotIn('xcresult', light)
        self.assertNotIn('diagnostics', light)
        for path in ['Watch-Recording.xcresult', 'Watch-Recording-attachments', 'Watch-Recording-diagnostics',
                     'Watch-Recording.json', 'Watch-Driver-Help.txt', 'Watch-System-Inventory.json',
                     'Watch-System-Inventory.raw.txt', 'Watch-OCR']:
            self.assertIn('/' + path, full)

    def test_workflow_tee_keeps_failing_watch_status(self):
        source = WORKFLOW.read_text()
        step = re.search(r'- name: Test the real Watch recording interface\n.*?        run: \|\n(.*?)(?=\n      - )', source, re.S)
        script = textwrap.dedent(step[1])
        fake = self.root/'python3'
        fake.write_text('#!/bin/sh\nprintf "synthetic watch failure\\n"\nexit 7\n')
        fake.chmod(0o755)
        import os
        result = subprocess.run(['bash', '-c', script], env={**os.environ, 'PATH': str(self.root)+os.pathsep+os.environ['PATH'],
                                'RUNNER_TEMP': str(self.root)}, capture_output=True, text=True)
        self.assertEqual(result.returncode, 7)
        self.assertEqual((self.root/'test.log').read_text(), 'synthetic watch failure\n')


if __name__ == '__main__':
    unittest.main()
