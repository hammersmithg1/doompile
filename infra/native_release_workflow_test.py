"""Main packaging reuses validation without weakening independent runs."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]


def workflow(name):
    return (ROOT / '.github/workflows' / (name + '.yml')).read_text()


class NativeReleaseWorkflowTests(unittest.TestCase):
    def test_runner_dependencies_are_pinned_to_reviewed_commits(self):
        for path in (ROOT / '.github/workflows').glob('*.yml'):
            for ref in re.findall(r'^\s*(?:-\s*)?uses:\s+([^\s#]+)', path.read_text(), re.M):
                if not ref.startswith('./'):
                    self.assertRegex(ref, r'^[^@]+@[0-9a-f]{40}$', str(path))

    def test_only_the_five_gate_main_release_requests_reuse(self):
        main = workflow('web')
        self.assertIn('cancel-in-progress: false', main)
        self.assertEqual(main.count('reuse_validation: true'), 2)
        for platform in ('ios', 'macos'):
            job = re.search(r'^  release-' + platform + r':\n(.*?)(?=^  [a-z-]+:|\Z)', main, re.M | re.S)[1]
            self.assertIn('needs: [check, ui, ios, macos, watch]', job)
            self.assertIn("github.ref == 'refs/heads/main' && github.event_name == 'push'", job)
            self.assertIn('reuse_validation: true', job)
            native = workflow(platform)
            self.assertIn('cancel-in-progress: false', native)
            self.assertIn('reuse_validation:', native.split('  workflow_dispatch:')[0])
            self.assertNotIn('reuse_validation:', native.split('  workflow_dispatch:')[1].split('permissions:')[0])
            self.assertIn('if: ${{ !inputs.reuse_validation }}', native)
        guard = workflow('ios').split('- name: Require a trusted release run')[1].split('- uses:')[0]
        self.assertIn('if [[ -n "$IOS_TEST_FILTER" ]]', guard)
        self.assertIn('inputs.test_filter', guard)
        self.assertIn('exit 1', guard)

    def test_only_validated_notarization_can_skip_the_unsigned_product(self):
        source = workflow('macos')
        gate = re.search(r'id: universal\n        if: (.+)', source)[1]
        self.assertEqual(gate, '${{ !inputs.reuse_validation || !inputs.signed_release }}')
        steps = source.split('      - ')
        for marker in ('Test atomic Mac update', 'Verify signed update delivery',
                       'Package unsigned developer build', 'name: Doompile-macOS-unsigned'):
            step, = [s for s in steps if marker in s]
            self.assertIn("if: steps.universal.outcome == 'success'", step)
        signed, = [s for s in steps if 'Sign and notarize release download' in s]
        self.assertIn('if: inputs.signed_release\n', signed)
        self.assertIn('macos-notarized', signed)
        self.assertIn('then symbols=apps/macos/dist/symbols', source)
        script = (ROOT / 'apps/macos/scripts/release.sh').read_text()
        self.assertIn('verify-signing.py "$application"', script)
        self.assertIn('Doompile.xcarchive/dSYMs', script)
        self.assertIn('xcrun stapler validate "$application"', script)
        self.assertIn('generate-appcast.py "$application"', script)
