import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('preview_project_generator', ROOT / 'apps/native/generate_project.py')
generator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(generator)


class PreviewProjectTests(unittest.TestCase):
    def test_preview_driver_is_opt_in_and_release_keeps_full_driver(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'apps/ios/Doompile').mkdir(parents=True)
            (root / 'package.json').write_text('{"version":"2.0.0"}')
            with patch.object(generator, 'REPO', root), patch.dict(os.environ, {
                'DOOMPILE_BUILD_COMMIT': 'test', 'DOOMPILE_PUBLIC_URL': '',
                'DOOMPILE_PREVIOUS_PUBLIC_URL': '', 'DOOMPILE_PREVIEW_UI_TESTS': '1',
            }):
                generator.generate('ios')
                project = root / 'apps/ios/Doompile.xcodeproj/project.pbxproj'
                self.assertIn('../native/PreviewTests.swift', project.read_text())
                self.assertNotIn('../native/NotesTests.swift', project.read_text())
                os.environ.pop('DOOMPILE_PREVIEW_UI_TESTS')
                generator.generate('ios')
                self.assertIn('../native/NotesTests.swift', project.read_text())
                self.assertNotIn('../native/PreviewTests.swift', project.read_text())


if __name__ == '__main__':
    unittest.main()
