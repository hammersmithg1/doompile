#!/usr/bin/env python3
"""Fail before compiling RN if the independent XCTest driver inherits its tools."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ('CC', 'CXX', 'LD', 'LDPLUSPLUS')
FLAGS = ('OTHER_LDFLAGS', 'OTHER_LIBTOOLFLAGS', 'FRAMEWORK_SEARCH_PATHS', 'LIBRARY_SEARCH_PATHS')


def validate(settings):
    for name in TOOLS:
        value = settings.get(name, '')
        executable = value if os.path.isabs(value) else shutil.which(value)
        if (not executable or '$' in value or
                Path(executable).name not in ('clang', 'clang++', 'ld') or
                not os.access(executable, os.X_OK)):
            raise ValueError(f'UI driver {name} must resolve to an executable Apple tool: {value!r}')
    for name in FLAGS:
        value = settings.get(name, '')
        if re.search(r'hermes|react|(?:-l|lib)Pods|/Pods/', value, re.IGNORECASE):
            raise ValueError(f'UI driver inherits application linking in {name}: {value!r}')
    for name in ('TEST_HOST', 'BUNDLE_LOADER'):
        if settings.get(name):
            raise ValueError(f'UI driver must run separately from the application: {name}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('platform', choices=('ios', 'macos'))
    args = parser.parse_args()
    project = ROOT / 'apps' / args.platform
    result = subprocess.run([
        'xcodebuild', '-project', str(project / 'Doompile.xcodeproj'),
        '-target', 'DoompileUITests', '-configuration', 'Release',
        '-sdk', 'iphonesimulator' if args.platform == 'ios' else 'macosx',
        '-showBuildSettings', '-json', 'CODE_SIGNING_ALLOWED=NO',
    ], capture_output=True, text=True, check=True, timeout=180)
    targets = json.loads(result.stdout)
    settings = next(target['buildSettings'] for target in targets if target['target'] == 'DoompileUITests')
    selected = {name: settings.get(name, '') for name in (*TOOLS, *FLAGS, 'TEST_HOST', 'BUNDLE_LOADER', 'PODS_ROOT', 'REACT_NATIVE_PATH')}
    output = project / 'build/ui-driver-settings.json'
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(selected, indent=2) + '\n')
    print(json.dumps(selected, indent=2), flush=True)
    validate(selected)
    print('UI driver uses executable SDK tools and no application runtime linking.')


if __name__ == '__main__':
    main()
