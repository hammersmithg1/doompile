"""Watch-only dispatch must not build or release the other application targets."""
import importlib.util
from pathlib import Path
import re
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('watch_preview', ROOT / '.agents/ci/watch_preview.py')
preview = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(preview)


class WatchWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.source = (ROOT / '.github/workflows/web.yml').read_text()
        self.jobs = dict(re.findall(r'^  ([a-z-]+):\n(.*?)(?=^  [a-z-]+:|\Z)', self.source.split('jobs:\n', 1)[1], re.S | re.M))

    def condition(self, job, *, watch_only=False, event='workflow_dispatch', draft=False):
        expression = re.search(r'^    if: (.+)$', self.jobs[job], re.M)[1]
        expression = expression.removeprefix('${{ ').removesuffix(' }}').replace('&&', ' and ').replace('||', ' or ')
        expression = re.sub(r'!(?!=)', 'not ', expression)
        context = {'inputs': SimpleNamespace(watch_only=watch_only),
                   'github': SimpleNamespace(event_name=event, ref='refs/heads/main', event=SimpleNamespace(pull_request=SimpleNamespace(draft=draft))),
                   'vars': SimpleNamespace(DOOMPILE_TESTFLIGHT_AUTO_UPLOAD='true', DOOMPILE_MACOS_RELEASE_ENABLED='true', DOOMPILE_DEPLOY_ENABLED='true')}
        return bool(eval(expression, {'__builtins__': {}}, context))

    def test_watch_only_dispatch_skips_heavy_jobs_but_runs_watch(self):
        self.assertRegex(self.source, r'watch_only:\n(?:.*\n){0,4}        default: false')
        for name in ('check', 'ui', 'ios', 'macos'):
            self.assertFalse(self.condition(name, watch_only=True), name)
            self.assertTrue(self.condition(name, watch_only=False), name)
        self.assertTrue(self.condition('watch', watch_only=True))
        self.assertIn('uses: ./.github/workflows/watch.yml', self.jobs['watch'])

    def test_normal_candidate_and_draft_gates_are_preserved(self):
        for name in ('check', 'ui', 'ios', 'macos', 'watch'):
            self.assertTrue(self.condition(name, event='push'), name)
            self.assertTrue(self.condition(name, event='pull_request'), name)
            self.assertFalse(self.condition(name, event='pull_request', draft=True), name)

    def test_watch_only_cannot_release_or_deliver_unvalidated_app(self):
        for name in ('release-ios', 'release-macos', 'delivery-web'):
            needs = re.search(r'^    needs: \[([^]]+)\]$', self.jobs[name], re.M)
            self.assertIsNotNone(needs)
            self.assertEqual({value.strip() for value in needs[1].split(',')}, {'check', 'ui', 'ios', 'macos', 'watch'})
            self.assertNotIn('always()', self.jobs[name])
        self.assertFalse(self.condition('release-ios', watch_only=True))
        self.assertFalse(self.condition('release-macos', watch_only=True))
        # Delivery also requires successful non-Watch needs, all skipped above.
        self.assertTrue(all(not self.condition(name, watch_only=True) for name in ('check', 'ui', 'ios', 'macos')))

    def test_watch_validation_compiles_device_only_transport_without_signing(self):
        source = (ROOT / '.github/workflows/watch.yml').read_text()
        self.assertIn("-destination 'generic/platform=watchOS'", source)
        self.assertIn('-sdk watchos', source)
        self.assertIn('CODE_SIGNING_ALLOWED=NO build', source)
        self.assertLess(source.index('Compile physical Watch variants'), source.index('Test the real Watch recording interface'))
        self.assertNotIn('apps/native/prepare.py', source)
        self.assertNotIn('pod install', source)

    def test_watch_simulator_selection_uses_only_available_watch_runtimes(self):
        payload = {'runtimes': [
            {'identifier': 'old', 'name': 'watchOS 10.5', 'version': '10.5', 'isAvailable': True},
            {'identifier': 'new', 'name': 'watchOS 26.2', 'version': '26.2', 'isAvailable': True},
            {'identifier': 'missing', 'name': 'watchOS 27', 'version': '27.0', 'isAvailable': False},
        ], 'devices': {
            'old': [{'udid': 'old-watch', 'name': 'Apple Watch Series 8', 'isAvailable': True}],
            'new': [{'udid': 'new-watch', 'name': 'Apple Watch Ultra 3', 'isAvailable': True}, {'udid': 'phone', 'name': 'iPhone', 'isAvailable': True}],
            'missing': [{'udid': 'unavailable', 'name': 'Apple Watch', 'isAvailable': True}],
        }}
        self.assertEqual(preview.select_watch(payload), 'new-watch')
        with self.assertRaisesRegex(ValueError, 'No available Apple Watch'):
            preview.select_watch({'runtimes': [], 'devices': {}})


if __name__ == '__main__':
    unittest.main()
