import gzip
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest
from unittest.mock import patch


class BackupVerificationTests(unittest.TestCase):
    def test_drive_backup_validates_publication_owner_tree_trash_and_objects(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            notebook, asset, target = self.audio_fixture(directory, 's3')
            self.addCleanup(notebook.close)
            owner = asset['bucket'][-36:]
            with sqlite3.connect(directory / 'identity.sqlite') as identity:
                identity.execute('CREATE TABLE public_logins(login TEXT,user_id TEXT,active INTEGER)')
                identity.execute('INSERT INTO public_logins VALUES (?,?,1)', ('writer', owner))
            identity.close()
            notebook.executescript('''DROP TABLE audio_assets;
                CREATE TABLE drive_entries(id TEXT PRIMARY KEY, parent TEXT, name TEXT, asset TEXT,
                                           updated TEXT, trashed TEXT, trash_root TEXT);
                CREATE TABLE publications(kind TEXT,target TEXT,slug TEXT,version TEXT,published_at TEXT,
                                          token TEXT,filename TEXT);''')
            folder = 'fa8220ed-c950-4725-9dba-29b47debd8a4'
            asset['mimeType'] = 'application/octet-stream'
            notebook.executemany('INSERT INTO drive_entries VALUES (?,?,?,?,?,NULL,NULL)', [
                (folder, None, 'Отчёты', None, asset['createdAt']),
                (asset['id'], folder, 'file.bin', json.dumps(asset), asset['createdAt']),
            ])
            notebook.execute("INSERT INTO publications VALUES ('file',?,'report',NULL,?,?,'file.bin')",
                             (asset['id'], asset['createdAt'], '6c6429cd-9360-4924-8526-604bbb5f2d2e'))
            notebook.commit()
            initial = self.verify(directory)
            self.assertEqual(initial.returncode, 0, initial.stderr)
            notebook.execute('UPDATE drive_entries SET parent=? WHERE id=?', (folder, folder))
            notebook.commit()
            self.assertIn('Folder cycle', self.verify(directory).stderr)
            notebook.execute('UPDATE drive_entries SET parent=NULL WHERE id=?', (folder,))
            notebook.execute('UPDATE drive_entries SET trashed=?,trash_root=?', (asset['createdAt'], folder))
            notebook.commit()
            self.assertIn('Unresolvable file publication', self.verify(directory).stderr)
            notebook.execute('DELETE FROM publications')
            notebook.commit()
            self.assertEqual(self.verify(directory).returncode, 0)
            target.write_bytes(b'X' * asset['size'])
            self.assertIn('checksum mismatch', self.verify(directory).stderr)

    def test_managed_manifest_cannot_replace_or_skip_objects(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            notebook, asset, target = self.audio_fixture(directory, 's3')
            notebook.close()
            target.unlink()
            target.parent.rmdir()
            manifest = directory / 's3/managed.json'
            with patch.dict(os.environ, DOOMPILE_S3_BUCKET='drive-test',
                                         DOOMPILE_S3_BUCKET_PREFIX='doompile'):
                data = {'version': 1, 'bucket': 'wrong-bucket', 'objects': []}
                manifest.write_text(json.dumps(data))
                self.assertIn('managed backup bucket', self.verify(directory).stderr)
                data['bucket'] = 'drive-test'
                manifest.write_text(json.dumps(data))
                self.assertIn('incomplete managed backup entry', self.verify(directory).stderr)
                entry = {'bucket': asset['bucket'], 'key': asset['sha256'], 'size': asset['size']}
                data['objects'] = [entry, entry]
                manifest.write_text(json.dumps(data))
                self.assertIn('Invalid S3 backup entry', self.verify(directory).stderr)

    def audio_fixture(self, directory, storage):
        owner = 'c2b23054-e742-4cd7-96c9-0149c41d453b'
        asset_id = '613e83a9-92e2-4cd7-8477-9b9395b503c0'
        identity = sqlite3.connect(directory / 'identity.sqlite')
        identity.execute('CREATE TABLE users(id TEXT PRIMARY KEY)')
        identity.execute('INSERT INTO users VALUES (?)', (owner,))
        identity.commit()
        identity.close()
        folder = directory / 'users' / owner
        folder.mkdir(parents=True)
        notebook = sqlite3.connect(folder / 'notes.sqlite')
        notebook.executescript('CREATE TABLE notes(id TEXT PRIMARY KEY,payload TEXT); CREATE TABLE audio_assets(id TEXT PRIMARY KEY,payload TEXT);')
        content = b'\x00\x00\x00\x14ftypM4A synthetic-audio'
        key = hashlib.sha256(content).hexdigest()
        bucket = 'doompile-' + owner if storage == 's3' else None
        metadata = {'id': asset_id, 'sha256': key, 'size': len(content), 'mimeType': 'audio/mp4',
                    'storage': storage, 'bucket': bucket, 'createdAt': '2026-11-29T10:00:00.000Z'}
        notebook.execute('INSERT INTO audio_assets VALUES (?,?)', (asset_id, json.dumps(metadata)))
        notebook.commit()
        target = directory / 's3' / bucket / key if bucket else folder / 'media' / key
        target.parent.mkdir(parents=True)
        target.write_bytes(content)
        return notebook, metadata, target

    def test_audio_metadata_requires_complete_private_checksum_matching_objects(self):
        for storage in ('filesystem', 's3'):
            with self.subTest(storage=storage), tempfile.TemporaryDirectory() as temporary:
                directory = Path(temporary)
                notebook, metadata, target = self.audio_fixture(directory, storage)
                try:
                    self.assertEqual(self.verify(directory).returncode, 0)
                    original = target.read_bytes()
                    target.write_bytes(b'x' * len(original))
                    self.assertNotEqual(self.verify(directory).returncode, 0, 'same-length corruption must fail checksum validation')
                    target.write_bytes(original[:-1])
                    self.assertNotEqual(self.verify(directory).returncode, 0)
                    target.write_bytes(original)
                    if storage == 's3':
                        notebook.execute('UPDATE audio_assets SET payload=?', (json.dumps({**metadata, 'bucket': 'doompile-00000000-0000-4000-8000-000000000000'}),))
                        notebook.commit()
                        self.assertNotEqual(self.verify(directory).returncode, 0)
                        notebook.execute('UPDATE audio_assets SET payload=?', (json.dumps(metadata),))
                        notebook.commit()
                    target.unlink()
                    self.assertNotEqual(self.verify(directory).returncode, 0)
                finally:
                    notebook.close()

    def test_filesystem_audio_survives_actual_snapshot_and_restore_copy(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            source = base / 'source'
            source.mkdir()
            notebook, metadata, target = self.audio_fixture(source, 'filesystem')
            notebook.close()
            backup = base / 'backup'
            environment = {**os.environ, 'DOOMPILE_DATA_DIR': str(source), 'DOOMPILE_STORAGE': 'filesystem', 'DOOMPILE_S3_ENDPOINT': ''}
            result = subprocess.run(['node', str(Path(__file__).with_name('backup.mjs')), str(backup)], env=environment, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(self.verify(backup).returncode, 0)
            copied = backup / target.relative_to(source)
            self.assertEqual(copied.read_bytes(), target.read_bytes())
            import shutil
            restored = base / 'restored'
            shutil.copytree(backup, restored)
            self.assertEqual(self.verify(restored).returncode, 0)

    def test_notebook_history_and_merge_bases_survive_backup_verification(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            owner = 'c2b23054-e742-4cd7-96c9-0149c41d453b'
            identity = sqlite3.connect(directory / 'identity.sqlite')
            identity.execute('CREATE TABLE users(id TEXT PRIMARY KEY)')
            identity.execute('INSERT INTO users VALUES (?)', (owner,))
            identity.commit()
            identity.close()
            folder = directory / 'users' / owner
            folder.mkdir(parents=True)
            database_path = folder / 'notes.sqlite'
            notebook = sqlite3.connect(database_path)
            notebook.executescript('''CREATE TABLE notes(id TEXT PRIMARY KEY,payload TEXT);
                CREATE TABLE note_versions(id TEXT,note_id TEXT,fingerprint TEXT,payload TEXT,recorded_at TEXT,kind TEXT);
                CREATE TABLE note_revisions(note_id TEXT,revision INTEGER,payload TEXT);
                CREATE TABLE note_mutations(note_id TEXT,fingerprint TEXT,base_revision INTEGER);''')
            note_id = '2eaf64c6-371a-4332-801b-a783ec176d59'
            original = {'id': note_id, 'title': 'Ранняя правка', 'content': {'type': 'doc'},
                        'revision': 0, 'preview': '', 'createdAt': '2026-01-01T00:00:00.000Z',
                        'updatedAt': '2026-01-01T00:00:01.000Z', 'deletedAt': None}
            current = {**original, 'title': 'Поздняя правка', 'revision': 1,
                       'updatedAt': '2026-01-01T00:00:02.000Z'}
            hashes = []
            for version_id, note in [('00000000-0000-4000-8000-000000000001', original),
                                     ('00000000-0000-4000-8000-000000000002', current)]:
                semantic = {key: value for key, value in note.items() if key not in ('revision', 'preview')}
                fingerprint = hashlib.sha256(json.dumps(semantic, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
                hashes.append(fingerprint)
                notebook.execute('INSERT INTO note_versions VALUES (?,?,?,?,?,?)',
                                 (version_id, note_id, fingerprint, json.dumps(note), current['updatedAt'], 'edit'))
                notebook.execute('INSERT INTO note_mutations VALUES (?,?,?)', (note_id, fingerprint, 0))
            notebook.execute('INSERT INTO notes VALUES (?,?)', (note_id, json.dumps(current)))
            notebook.execute('INSERT INTO note_revisions VALUES (?,?,?)', (note_id, 1, json.dumps(current)))
            notebook.commit()
            before = database_path.read_bytes()
            result = self.verify(directory)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(database_path.read_bytes(), before)
            notebook.execute('UPDATE note_versions SET payload=? WHERE fingerprint=?', (json.dumps({**original, 'title': 'Повреждена'}), hashes[0]))
            notebook.commit()
            self.assertNotEqual(self.verify(directory).returncode, 0)
            notebook.execute('UPDATE note_versions SET payload=? WHERE fingerprint=?', (json.dumps(original), hashes[0]))
            notebook.execute('DELETE FROM note_revisions')
            notebook.commit()
            self.assertNotEqual(self.verify(directory).returncode, 0)
            notebook.execute('INSERT INTO note_revisions VALUES (?,?,?)', (note_id, 1, json.dumps(current)))
            notebook.execute('DELETE FROM note_versions WHERE fingerprint=?', (hashes[0],))
            notebook.commit()
            self.assertNotEqual(self.verify(directory).returncode, 0)
            notebook.close()

    def test_new_notebook_backup_verifies_without_legacy_tables(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            owner = 'c2b23054-e742-4cd7-96c9-0149c41d453b'
            identity = sqlite3.connect(directory / 'identity.sqlite')
            identity.execute('CREATE TABLE users(id TEXT PRIMARY KEY)')
            identity.execute('INSERT INTO users VALUES (?)', (owner,))
            identity.commit()
            identity.close()
            folder = directory / 'users' / owner
            folder.mkdir(parents=True)
            notebook = sqlite3.connect(folder / 'notes.sqlite')
            notebook.execute('CREATE TABLE notes(id TEXT PRIMARY KEY,payload TEXT)')
            note_id = '2eaf64c6-371a-4332-801b-a783ec176d59'
            notebook.execute('INSERT INTO notes VALUES (?,?)', (note_id, json.dumps({'id': note_id, 'title': 'New note', 'content': {'type': 'doc'}, 'revision': 1})))
            notebook.commit()
            self.assertEqual(self.verify(directory).returncode, 0)
            notebook.execute('UPDATE notes SET payload=?', ('{}',))
            notebook.commit()
            self.assertNotEqual(self.verify(directory).returncode, 0)
            notebook.close()

    def verify(self, directory):
        return subprocess.run(
            ['node', str(Path(__file__).with_name('verify-backup.mjs')), str(directory)],
            capture_output=True, text=True,
        )

    def fixture(self, directory):
        attachment_id = '613e83a9-92e2-4cd7-8477-9b9395b503c0'
        database = sqlite3.connect(directory / 'doompile.sqlite')
        database.execute('CREATE TABLE notes (payload TEXT NOT NULL)')
        database.execute('INSERT INTO notes VALUES (?)', (json.dumps({
            'attachments': [{'url': '/api/attachments/' + attachment_id, 'size': 3}],
        }),))
        database.commit()
        database.close()
        (directory / 'attachments').mkdir()
        (directory / 'attachments' / attachment_id).write_bytes(b'abc')
        return directory / 'attachments' / attachment_id

    def test_valid_backup_is_read_without_modifying_it(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            self.fixture(directory)
            before = (directory / 'doompile.sqlite').read_bytes()
            result = self.verify(directory)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual((directory / 'doompile.sqlite').read_bytes(), before)

    def test_missing_and_incomplete_attachment_are_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            attachment = self.fixture(directory)
            attachment.write_bytes(b'a')
            self.assertNotEqual(self.verify(directory).returncode, 0)
            attachment.unlink()
            self.assertNotEqual(self.verify(directory).returncode, 0)

    def test_broken_database_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            (directory / 'doompile.sqlite').write_bytes(b'not a database')
            self.assertNotEqual(self.verify(directory).returncode, 0)

    def test_history_hashes_and_referenced_blobs_are_verified(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            self.fixture(directory)
            database = sqlite3.connect(directory / 'doompile.sqlite')
            database.executescript('CREATE TABLE note_history_blobs(hash TEXT PRIMARY KEY,payload BLOB); CREATE TABLE note_versions(note_id TEXT,revision INTEGER,parent_revision INTEGER,delta_hash TEXT,checkpoint_hash TEXT,input_hash TEXT,snapshot_hash TEXT,legacy_hash TEXT); CREATE TABLE note_replicas(note_id TEXT,state BLOB);')
            data = b'synthetic saved version'
            key = hashlib.sha256(data).hexdigest()
            database.execute('INSERT INTO note_history_blobs VALUES (?,?)', (key, gzip.compress(data)))
            database.execute('INSERT INTO note_versions VALUES (?,?,NULL,?,NULL,NULL,NULL,NULL)', ('note', 1, key))
            database.commit()
            self.assertEqual(self.verify(directory).returncode, 0)
            database.execute('UPDATE note_history_blobs SET payload=?', (gzip.compress(b'damaged version'),))
            database.commit()
            self.assertNotEqual(self.verify(directory).returncode, 0)
            database.execute('DELETE FROM note_history_blobs')
            database.commit()
            self.assertNotEqual(self.verify(directory).returncode, 0)
            database.close()
