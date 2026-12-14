#!/usr/bin/env python3
"""Bundle a single immutable React Native app, generate its host, integrate Pods."""
from pathlib import Path
import argparse
import json
import os
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser()
parser.add_argument('platform', choices=['ios', 'macos'])
parser.add_argument('--skip-pods', action='store_true')
args = parser.parse_args()
if args.platform == 'macos':
    from patch_macos_runtime import patch_macos_runtime
    patch_macos_runtime(ROOT)
else:
    from patch_ios_runtime import patch_ios_runtime
    patch_ios_runtime(ROOT)
environment = {**os.environ, 'DOOMPILE_NATIVE_PLATFORM': args.platform, 'RCT_NEW_ARCH_ENABLED': '1'}
bundle = ROOT / 'apps' / args.platform / 'Doompile/Bundle'
bundle.mkdir(parents=True, exist_ok=True)
subprocess.run(['npm', 'run', 'editor:build'], cwd=ROOT, env=environment, check=True)
subprocess.run(['node', str(ROOT / 'node_modules' / ('react-native-macos' if args.platform == 'macos' else 'react-native') / 'cli.js'), 'bundle', '--entry-file', 'index.js', '--platform', args.platform, '--dev', 'false', '--minify', 'true', '--max-workers', '2', '--bundle-output', str(bundle / 'main.jsbundle'), '--sourcemap-output', str(bundle / 'main.jsbundle.map'), '--assets-dest', str(bundle)], cwd=ROOT, env=environment, check=True)
subprocess.run([sys.executable, str(ROOT / 'apps' / args.platform / 'generate_project.py')], cwd=ROOT, env=environment, check=True)
if not args.skip_pods:
    # RN and Microsoft's fork are both installed for our two targets. Give
    # codegen only this target's runtime to avoid duplicate FBReactNativeSpec.
    runtime = 'react-native-macos' if args.platform == 'macos' else 'react-native'
    generated = ROOT / 'apps' / args.platform / 'build/generated/autolinking/autolinking.json'
    generated.parent.mkdir(parents=True, exist_ok=True)
    generated.write_text(json.dumps({
        'reactNativePath': str(ROOT / 'node_modules' / runtime),
        'dependencies': {runtime: {'root': str(ROOT / 'node_modules' / runtime)}},
    }))
    subprocess.run(['pod', 'install', '--project-directory=' + str(ROOT / 'apps' / args.platform)], cwd=ROOT, env=environment, check=True)
