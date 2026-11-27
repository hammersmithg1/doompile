import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('mac_update_configuration', Path(__file__).resolve().parents[1] / 'apps/macos/update_configuration.py')
configuration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(configuration)


class MacBuildNumberTests(unittest.TestCase):
    def test_validation_build_uses_the_same_monotonic_series_as_the_update_channel(self):
        number = configuration.release_build_number({
            'DOOMPILE_MACOS_BUILD_SERIES': '40', 'GITHUB_RUN_ID': '45999705540',
            'GITHUB_RUN_ATTEMPT': '2', 'GITHUB_RUN_NUMBER': '300',
        })
        self.assertEqual(number, '40.45999705540.2')

    def test_explicit_release_build_number_is_preserved(self):
        self.assertEqual(configuration.release_build_number({'DOOMPILE_MACOS_BUILD_NUMBER': '41.9.1'}), '41.9.1')

    def test_incomplete_ci_series_cannot_create_a_downgrade_build(self):
        with self.assertRaises(ValueError):
            configuration.release_build_number({'DOOMPILE_MACOS_BUILD_SERIES': '40', 'GITHUB_RUN_NUMBER': '300'})


if __name__ == '__main__':
    unittest.main()
