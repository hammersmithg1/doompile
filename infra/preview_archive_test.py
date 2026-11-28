"""Archive transport checks independent of native compilation/signing."""
import importlib.util
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location('preview_archive', Path(__file__).resolve().parents[1] / '.agents/ci/preview_archive.py')
archive = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(archive)


class PreviewArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.cache = self.root / 'cache'
        self.cache.mkdir()
        self.manifest = json.dumps({'kind': archive.KIND, 'schema': 1, 'key': 'native-key'}).encode()
        (self.cache / 'manifest.json').write_bytes(self.manifest)
        self.products = self.cache / 'Products'
        self.products.mkdir()
        self.target = self.root / 'cache.tar.gz'
        self.restored = self.root / 'restored'

    def member(self, name, kind=tarfile.REGTYPE, *, data=b'', link='', size=None, mode=0o644):
        member = tarfile.TarInfo(name)
        member.type = kind
        member.size = len(data) if size is None and kind == tarfile.REGTYPE else (size or 0)
        member.linkname = link
        member.mode = mode
        return member, data

    def malicious_archive(self, members, *, include_manifest=True):
        with tarfile.open(self.target, 'w:gz') as output:
            if include_manifest:
                manifest, data = self.member('manifest.json', data=self.manifest)
                output.addfile(manifest, io.BytesIO(data))
            for member, data in members:
                output.addfile(member, io.BytesIO(data) if member.isfile() else None)

    def assert_rejected(self):
        with self.assertRaises((ValueError, tarfile.TarError)):
            archive.unpack(self.target, self.restored)
        self.assertFalse(self.restored.exists())
        self.assertFalse(list(self.root.glob('.preview-import-*')))

    def test_round_trip_preserves_native_bytes_executable_modes_and_framework_links(self):
        framework = self.products / 'Debug/Doompile.app/Contents/Frameworks/Engine.framework'
        binary = framework / 'Versions/A/Engine'
        binary.parent.mkdir(parents=True)
        binary.parent.chmod(0o750)
        binary.write_bytes(b'native binary\x00\xff')
        binary.chmod(0o755)
        (framework / 'Versions/Current').symlink_to('A')
        (framework / 'Engine').symlink_to('Versions/Current/Engine')
        archive.pack(self.cache, self.target)
        archive.unpack(self.target, self.restored)
        restored = self.restored / binary.relative_to(self.cache)
        self.assertEqual(restored.read_bytes(), binary.read_bytes())
        self.assertEqual(restored.stat().st_mode & 0o777, 0o755)
        self.assertEqual(restored.parent.stat().st_mode & 0o777, 0o750)
        self.assertEqual((restored.parent.parent / 'Current').readlink(), Path('A'))
        self.assertEqual((self.restored / framework.relative_to(self.cache) / 'Engine').read_bytes(), binary.read_bytes())
        self.assertEqual((self.restored / 'manifest.json').read_bytes(), self.manifest)

    def test_pack_flattens_regular_hardlinks_and_cannot_overwrite_or_include_itself(self):
        first = self.products / 'first'
        first.write_bytes(b'product')
        os.link(first, self.products / 'second')
        archive.pack(self.cache, self.target)
        with tarfile.open(self.target) as contents:
            self.assertTrue(all(not member.islnk() for member in contents))
        with self.assertRaisesRegex(ValueError, 'new'):
            archive.pack(self.cache, self.target)
        with self.assertRaisesRegex(ValueError, 'outside'):
            archive.pack(self.cache, self.cache / 'recursive.tar.gz')
        self.restored.mkdir()
        with self.assertRaisesRegex(ValueError, 'new'):
            archive.unpack(self.target, self.restored)

    def test_manifest_is_required_regular_and_correct_kind(self):
        for members, included in (([], False), ([self.member('manifest.json', data=b'{}')], False),
                                  ([self.member('manifest.json', tarfile.SYMTYPE, link='Products/data')], False)):
            with self.subTest(members=members):
                self.malicious_archive(members, include_manifest=included)
                self.assert_rejected()

    def test_absolute_parent_and_unexpected_paths_are_rejected_before_any_write(self):
        for name in ('/tmp/escape', '../escape', 'Products/../../escape',
                     'Products/./escape', 'Products//escape', 'outside.txt'):
            with self.subTest(name=name):
                self.malicious_archive([self.member(name, data=b'attack')])
                self.assert_rejected()
        self.assertFalse((self.root / 'escape').exists())

    def test_absolute_escaping_chained_and_cyclic_symlinks_are_rejected(self):
        cases = (
            [self.member('Products/link', tarfile.SYMTYPE, link='/tmp')],
            [self.member('Products/link', tarfile.SYMTYPE, link='../../escape')],
            [self.member('Products/a', tarfile.SYMTYPE, link='b/../..'),
             self.member('Products/b', tarfile.SYMTYPE, link='..')],
            [self.member('Products/a', tarfile.SYMTYPE, link='b'),
             self.member('Products/b', tarfile.SYMTYPE, link='a')],
        )
        for members in cases:
            with self.subTest(members=members):
                self.malicious_archive(members)
                self.assert_rejected()

    def test_no_archive_entry_may_traverse_a_symlink_even_if_declared_later(self):
        link = self.member('Products/link', tarfile.SYMTYPE, link='safe')
        child = self.member('Products/link/child', data=b'attack')
        for members in ([link, child], [child, link]):
            with self.subTest(members=members):
                self.malicious_archive(members)
                self.assert_rejected()

    def test_duplicate_paths_and_file_parent_collisions_are_rejected(self):
        cases = (
            [self.member('Products/entry', data=b'a'), self.member('Products/entry', data=b'b')],
            [self.member('Products', tarfile.DIRTYPE), self.member('Products/', tarfile.DIRTYPE)],
            [self.member('Products/entry', data=b'a'), self.member('Products/entry/child', data=b'b')],
        )
        for members in cases:
            with self.subTest(members=members):
                self.malicious_archive(members)
                self.assert_rejected()

    def test_hardlinks_devices_fifos_and_sparse_members_are_rejected(self):
        for kind in (tarfile.LNKTYPE, tarfile.CHRTYPE, tarfile.BLKTYPE, tarfile.FIFOTYPE, tarfile.GNUTYPE_SPARSE):
            with self.subTest(kind=kind):
                self.malicious_archive([self.member('Products/special', kind, link='manifest.json')])
                self.assert_rejected()

    def test_member_count_and_unpacked_size_are_bounded(self):
        self.malicious_archive([self.member('Products/data', data=b'large data')])
        with patch.object(archive, 'MAX_BYTES', len(self.manifest)):
            self.assert_rejected()
        with patch.object(archive, 'MAX_MEMBERS', 1):
            self.assert_rejected()

    def test_hidden_metadata_header_size_is_bounded_before_tarfile_reads_it(self):
        oversized = tarfile.TarInfo('././@PaxHeader')
        oversized.type = tarfile.XHDTYPE
        oversized.size = archive.MAX_METADATA_BYTES + 1
        raw = oversized.tobuf(format=tarfile.USTAR_FORMAT)
        import gzip
        with gzip.open(self.target, 'wb') as output:
            output.write(raw)
        with self.assertRaisesRegex(ValueError, 'metadata'):
            archive.unpack(self.target, self.restored)
        self.assertFalse(self.restored.exists())

    def test_pack_rejects_external_source_links_without_leaving_archive(self):
        (self.products / 'external').symlink_to(self.root / 'outside')
        with self.assertRaisesRegex(ValueError, 'relative targets'):
            archive.pack(self.cache, self.target)
        self.assertFalse(self.target.exists())


if __name__ == '__main__':
    unittest.main()
