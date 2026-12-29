"""The two hosted web jobs cover one production build and all local checks."""
import json
from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


def verification(mode):
    # Record the real entry point's child commands without running nested suites.
    script = """
        import processes from 'node:child_process';
        import { syncBuiltinESMExports } from 'node:module';
        const commands = [];
        processes.spawnSync = (name, args) => {
          commands.push([name, ...args].join(' '));
          return {status:0};
        };
        syncBuiltinESMExports();
        process.argv = ['node', 'scripts/verify.mjs', process.argv[1]];
        await import('./scripts/verify.mjs');
        console.log(JSON.stringify(commands));
    """
    result = subprocess.check_output(
        ['node', '--input-type=module', '--eval', script, mode], cwd=ROOT, text=True,
    )
    return json.loads(result.splitlines()[-1])


class WebWorkflowTests(unittest.TestCase):
    def test_preview_runner_is_the_only_native_exception_to_main_pushes(self):
        source = (ROOT / '.github/workflows/web.yml').read_text()
        push = source.split('\n  push:\n', 1)[1].split('\n  pull_request:', 1)[0]
        self.assertIn('branches: [main]', push)
        paths = push.split('paths-ignore:\n', 1)[1]
        ignored = {line.strip().removeprefix('- ').strip("'")
                   for line in paths.splitlines() if line.strip() and not line.lstrip().startswith('#')}
        self.assertEqual(ignored, {
            'docs/**', 'README.md', 'AGENTS.md', '.agents/AGENTS.md',
            '.github/workflows/native-preview.yml', 'apps/native/PreviewTests.swift',
            'infra/native_preview_workflow_test.py',
        })
        for name in ('ios', 'macos', 'web'):
            workflow = (ROOT / f'.github/workflows/{name}.yml').read_text()
            self.assertNotIn('DOOMPILE_PREVIEW_UI_TESTS', workflow)

    @unittest.skipUnless(shutil.which('node'), 'requires Node')
    def test_only_the_production_build_moves_into_ui(self):
        full, checks, ui = map(verification, ('web', 'checks', 'ui'))
        self.assertEqual(full[:-1], checks)
        self.assertIn('next build apps/web --webpack', full[-1])
        self.assertIn('npm run typecheck', checks)
        self.assertIn('npm test', checks)
        install = 'node infra/agent/node_modules/@anthropic-ai/claude-code/install.cjs'
        suites = 'node --test infra/agent/codex.test.mjs infra/agent/void.test.mjs'
        self.assertLess(checks.index(install), checks.index(suites))
        self.assertTrue(any('unittest discover' in command for command in checks))
        self.assertTrue(ui[-1].startswith('npm run test:ui'))

    def test_standalone_is_exercised_before_upload(self):
        source = (ROOT / '.github/workflows/web.yml').read_text()
        checks, ui = source.split('\n  ui:\n')
        self.assertIn('npm run verify -- checks\n', checks)
        self.assertNotIn('web-standalone', checks)
        self.assertLess(ui.index('npm run verify:ui'), ui.index('name: web-standalone'))
        self.assertIn('apps/web/.next-ui-build/standalone', ui)
        self.assertIn('apps/web/.next-ui-build/static', ui)
        self.assertIn('if-no-files-found: error', ui)
        self.assertEqual(source.count('needs: [check, ui, ios, macos, watch]'), 3)
        fixture = (ROOT / 'scripts/mvp-test-server.mjs').read_text()
        self.assertIn('if (focus && process.env.CI) throw', fixture)
        self.assertIn('!process.env.CI && process.env.DOOMPILE_VERIFIED_BUILD_ID', fixture)
        self.assertIn("focus ? 'editor:build' : 'build'", fixture)
        self.assertIn("path.join(app, 'server.js')", fixture)
        self.assertNotIn("'start', 'apps/web'", fixture)
