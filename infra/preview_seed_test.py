import copy
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import stat
import tempfile
import unittest
import zipfile


SPEC = importlib.util.spec_from_file_location('preview_seed', Path(__file__).resolve().parents[1] / '.agents/ci/preview_seed.py')
seed = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(seed)


class PreviewSeedTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.run = {
            'id': 123, 'run_attempt': 2, 'head_sha': 'a' * 40,
            'status': 'completed', 'conclusion': 'success', 'event': 'workflow_dispatch',
            'path': seed.WORKFLOW, 'repository': {'id': 456}, 'head_repository': {'id': 456},
        }
        self.archive = self.make_zip([(seed.ARCHIVE, b'compressed native shell', stat.S_IFREG | 0o600)])
        self.artifact = {
            'id': 789, 'name': 'native-preview-shell-ios-2', 'expired': False,
            'size_in_bytes': len(self.archive), 'digest': 'sha256:' + hashlib.sha256(self.archive).hexdigest(),
            'workflow_run': {'id': 123, 'repository_id': 456, 'head_repository_id': 456, 'head_sha': 'a' * 40},
        }
        self.artifacts = {'total_count': 1, 'artifacts': [self.artifact]}

    @staticmethod
    def make_zip(entries):
        output = io.BytesIO()
        with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            for name, contents, mode in entries:
                member = zipfile.ZipInfo(name)
                member.create_system = 3
                member.external_attr = mode << 16
                archive.writestr(member, contents)
        return output.getvalue()

    def selected(self):
        return seed.select_seed(self.run, self.artifacts, 'ios', 456)

    def downloaded(self, contents=None):
        path = self.root / 'download.zip'
        path.write_bytes(self.archive if contents is None else contents)
        return path

    def test_select_success_binds_run_attempt_platform_commit_and_digest(self):
        result = self.selected()
        self.assertEqual(result['run'], 123)
        self.assertEqual(result['attempt'], 2)
        self.assertEqual(result['artifact_id'], 789)
        self.assertEqual(result['artifact_name'], 'native-preview-shell-ios-2')
        self.assertEqual(result['commit'], self.run['head_sha'])
        self.assertEqual(result['digest'], self.artifact['digest'])
        mac = copy.deepcopy(self.artifacts)
        mac['artifacts'][0]['name'] = 'native-preview-shell-macos-2'
        self.assertEqual(seed.select_seed(self.run, mac, 'macos', 456)['platform'], 'macos')

    def test_rejects_wrong_artifact_run_repository_and_commit(self):
        for field, wrong in [('id', 124), ('repository_id', 457), ('head_repository_id', 457), ('head_sha', 'b' * 40)]:
            with self.subTest(field=field):
                rows = copy.deepcopy(self.artifacts)
                rows['artifacts'][0]['workflow_run'][field] = wrong
                with self.assertRaisesRegex(ValueError, 'does not belong'):
                    seed.select_seed(self.run, rows, 'ios', 456)

    def test_rejects_fork_and_wrong_repository_run(self):
        for field in ('repository', 'head_repository'):
            with self.subTest(field=field):
                run = copy.deepcopy(self.run)
                run[field]['id'] = 457
                with self.assertRaisesRegex(ValueError, 'same repository'):
                    seed.select_seed(run, self.artifacts, 'ios', 456)

    def test_rejects_unsuccessful_wrong_workflow_and_non_manual_run(self):
        for field, wrong in [('status', 'in_progress'), ('conclusion', 'failure'),
                             ('event', 'pull_request'), ('path', '.github/workflows/web.yml')]:
            with self.subTest(field=field):
                run = copy.deepcopy(self.run)
                run[field] = wrong
                with self.assertRaises(ValueError):
                    seed.select_seed(run, self.artifacts, 'ios', 456)

    def test_rejects_stale_attempt_and_wrong_platform(self):
        self.artifact['name'] = 'native-preview-shell-ios-1'
        with self.assertRaisesRegex(ValueError, 'exactly one'):
            self.selected()
        self.artifact['name'] = 'native-preview-shell-macos-2'
        with self.assertRaisesRegex(ValueError, 'exactly one'):
            self.selected()

    def test_rejects_duplicate_expired_and_incomplete_artifact_lists(self):
        rows = copy.deepcopy(self.artifacts)
        rows['artifacts'].append(copy.deepcopy(rows['artifacts'][0]))
        rows['total_count'] = 2
        with self.assertRaisesRegex(ValueError, 'exactly one'):
            seed.select_seed(self.run, rows, 'ios', 456)
        self.artifact['expired'] = True
        with self.assertRaisesRegex(ValueError, 'expired'):
            self.selected()
        self.artifact['expired'] = False
        self.artifacts['total_count'] = 101
        with self.assertRaisesRegex(ValueError, 'complete artifact list'):
            self.selected()

    def test_rejects_missing_or_malformed_digest(self):
        for digest in (None, '', 'sha256:no', 'md5:' + 'a' * 32):
            with self.subTest(digest=digest):
                self.artifact['digest'] = digest
                with self.assertRaisesRegex(ValueError, 'SHA-256'):
                    self.selected()

    def test_extracts_only_regular_archive_after_hash_verification(self):
        result = seed.extract_seed(self.downloaded(), self.selected(), self.root / 'output')
        output = Path(result['archive'])
        self.assertEqual(output.name, seed.ARCHIVE)
        self.assertEqual(output.read_bytes(), b'compressed native shell')
        self.assertEqual(list(output.parent.iterdir()), [output])
        self.assertEqual(result['artifact_id'], 789)

    def test_rejects_tampered_zip_before_creating_output(self):
        changed = bytearray(self.archive)
        changed[len(changed) // 2] ^= 1
        for contents in (self.archive + b'changed', self.archive[:-1], bytes(changed)):
            with self.subTest(length=len(contents)):
                output = self.root / 'output'
                with self.assertRaisesRegex(ValueError, 'digest and size'):
                    seed.extract_seed(self.downloaded(contents), self.selected(), output)
                self.assertFalse(output.exists())

    def test_rejects_unsafe_or_unexpected_zip_members_atomically(self):
        cases = [
            [('../native-shell.tar.gz', b'bad', stat.S_IFREG | 0o600)],
            [('/native-shell.tar.gz', b'bad', stat.S_IFREG | 0o600)],
            [('folder/native-shell.tar.gz', b'bad', stat.S_IFREG | 0o600)],
            [(seed.ARCHIVE, b'/etc/passwd', stat.S_IFLNK | 0o777)],
            [(seed.ARCHIVE, b'bad', stat.S_IFDIR | 0o700)],
            [(seed.ARCHIVE, b'', stat.S_IFREG | 0o600)],
            [(seed.ARCHIVE, b'ok', stat.S_IFREG | 0o600), ('unexpected', b'bad', stat.S_IFREG | 0o600)],
        ]
        for entries in cases:
            with self.subTest(entries=entries):
                data = self.make_zip(entries)
                metadata = self.selected()
                metadata['artifact_size'] = len(data)
                metadata['digest'] = 'sha256:' + hashlib.sha256(data).hexdigest()
                output = self.root / 'output'
                with self.assertRaises(ValueError):
                    seed.extract_seed(self.downloaded(data), metadata, output)
                self.assertFalse(output.exists())
                self.assertFalse(list(self.root.glob('.preview-seed-*')))

    def test_refuses_existing_output_and_unvalidated_seed(self):
        output = self.root / 'output'
        output.mkdir()
        marker = output / 'keep'
        marker.write_text('unchanged')
        with self.assertRaisesRegex(ValueError, 'new output'):
            seed.extract_seed(self.downloaded(), self.selected(), output)
        self.assertEqual(marker.read_text(), 'unchanged')
        metadata = self.selected()
        metadata['kind'] = 'release'
        with self.assertRaisesRegex(ValueError, 'validated native preview'):
            seed.extract_seed(self.downloaded(), metadata, self.root / 'new')


if __name__ == '__main__':
    unittest.main()
