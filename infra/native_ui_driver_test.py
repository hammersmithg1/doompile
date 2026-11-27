import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('verify_ui_driver', Path(__file__).resolve().parents[1] / 'apps/native/verify_ui_driver.py')
driver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(driver)


class NativeUIDriverTests(unittest.TestCase):
    def setUp(self):
        self.settings = {name: '/usr/bin/clang++' if name in ('CXX', 'LDPLUSPLUS') else '/usr/bin/clang' for name in driver.TOOLS}

    @patch.object(driver.os, 'access', return_value=True)
    def test_independent_driver_uses_sdk_compilers(self, _access):
        driver.validate(self.settings)

    @patch.object(driver.os, 'access', return_value=True)
    def test_missing_pods_root_cannot_leak_a_react_native_compiler_wrapper(self, _access):
        self.settings['LD'] = '/../../../node_modules/react-native-macos/scripts/xcode/ccache-clang.sh'
        with self.assertRaisesRegex(ValueError, 'UI driver LD'):
            driver.validate(self.settings)

    @patch.object(driver.os, 'access', return_value=True)
    def test_ui_driver_cannot_link_the_application_hermes_engine(self, _access):
        self.settings['OTHER_LDFLAGS'] = '-framework hermes'
        with self.assertRaisesRegex(ValueError, 'application linking'):
            driver.validate(self.settings)


if __name__ == '__main__':
    unittest.main()
