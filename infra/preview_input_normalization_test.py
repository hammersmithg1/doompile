"""Exact generated-input guards without CocoaPods, Xcode or native compilation."""
import hashlib
import importlib.util
import json
from pathlib import Path
import plistlib
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('preview_input_normalization', ROOT / '.agents/ci/normalize_preview_inputs.py')
normalizer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(normalizer)
CANONICAL = plistlib.dumps({'NSPrivacyAccessedAPITypes': [{
    'NSPrivacyAccessedAPIType': 'NSPrivacyAccessedAPICategoryUserDefaults',
    'NSPrivacyAccessedAPITypeReasons': ['CA92.1'],
}]}, sort_keys=False)


class PreviewInputNormalizationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.target = self.root / normalizer.INPUT
        self.target.parent.mkdir(parents=True)
        self.target.write_bytes(CANONICAL)
        self.target.chmod(0o644)
        self.package = self.root / 'package.json'
        self.pin('0.83.10')

    def pin(self, value):
        self.package.write_text(json.dumps({'dependencies': {'react-native': value}}))

    def snapshot(self):
        return {str(path.relative_to(self.root)): path.read_bytes()
                for path in self.root.rglob('*') if path.is_file()}

    def test_exact_known_cocoapods_bytes_and_reasons_are_materialized(self):
        self.assertEqual(hashlib.sha256(CANONICAL).hexdigest(), normalizer.CANONICAL_SHA256)
        result = normalizer.normalize(self.root, 'ios')
        self.assertEqual(result['status'], 'normalized')
        self.assertTrue(result['changed'])
        self.assertEqual(result['beforeSHA256'], normalizer.CANONICAL_SHA256)
        self.assertEqual(result['afterSHA256'], '1014eba13b3b856bb58864c4b04d770b45bd042529676f34a99dda7130b114b7')
        self.assertEqual(hashlib.sha256(self.target.read_bytes()).hexdigest(), result['afterSHA256'])
        self.assertEqual(self.target.stat().st_mode & 0o777, 0o644)
        self.assertEqual([(item['NSPrivacyAccessedAPIType'], item['NSPrivacyAccessedAPITypeReasons'])
                          for item in plistlib.loads(self.target.read_bytes())['NSPrivacyAccessedAPITypes']], [
            ('NSPrivacyAccessedAPICategoryFileTimestamp', ['C617.1']),
            ('NSPrivacyAccessedAPICategoryUserDefaults', ['CA92.1']),
            ('NSPrivacyAccessedAPICategorySystemBootTime', ['35F9.1']),
        ])

    def test_generated_input_is_idempotent_without_rewriting(self):
        normalizer.normalize(self.root, 'ios')
        original, metadata = self.target.read_bytes(), self.target.stat()
        result = normalizer.normalize(self.root, 'ios')
        self.assertEqual(result['status'], 'unchanged')
        self.assertFalse(result['changed'])
        self.assertEqual(result['beforeSHA256'], result['afterSHA256'])
        self.assertEqual(self.target.read_bytes(), original)
        self.assertEqual(self.target.stat().st_mtime_ns, metadata.st_mtime_ns)
        self.assertEqual(self.target.stat().st_ino, metadata.st_ino)

    def test_unknown_manifest_is_rejected_before_any_write(self):
        self.target.write_bytes(b'unknown source privacy manifest\n')
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, 'Unknown Watch privacy input'):
            normalizer.normalize(self.root, 'ios')
        self.assertEqual(self.snapshot(), before)

    def test_unknown_or_ranged_version_is_rejected_before_any_write(self):
        for version in ('^0.83.10', '0.83.11', '0.84.0', None):
            with self.subTest(version=version):
                self.pin(version)
                before = self.snapshot()
                with self.assertRaisesRegex(ValueError, 'exact React Native'):
                    normalizer.normalize(self.root, 'ios')
                self.assertEqual(self.snapshot(), before)

    def test_macos_is_a_noop_even_without_ios_inputs(self):
        empty = self.root / 'empty-mac-checkout'
        result = normalizer.normalize(empty, 'macos')
        self.assertEqual(result, {'schema': 1, 'platform': 'macos', 'status': 'not-required', 'changed': False})
        self.assertFalse(empty.exists())

    def test_symlink_input_is_rejected_before_writing_its_destination(self):
        outside = self.root / 'unrelated-manifest'
        outside.write_bytes(CANONICAL)
        self.target.unlink()
        self.target.symlink_to(outside)
        with self.assertRaisesRegex(ValueError, 'regular source paths'):
            normalizer.normalize(self.root, 'ios')
        self.assertEqual(outside.read_bytes(), CANONICAL)
        self.assertTrue(self.target.is_symlink())


if __name__ == '__main__':
    unittest.main()
