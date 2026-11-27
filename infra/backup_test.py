import gzip
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest


class BackupVerificationTests(unittest.TestCase):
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
