#!/usr/bin/env python3
"""Compile and test the independent Watch app without React Native or Pods."""
import json
import os
from pathlib import Path
import subprocess


def select_watch(payload):
    runtimes = {runtime['identifier']: runtime for runtime in payload['runtimes'] if runtime.get('isAvailable') and runtime.get('name', '').startswith('watchOS')}
    candidates = []
    for runtime, devices in payload['devices'].items():
        if runtime not in runtimes:
            continue
        version = tuple(int(part) for part in runtimes[runtime]['version'].split('.'))
        for device in devices:
            if device.get('isAvailable') and 'Apple Watch' in device.get('name', ''):
                candidates.append((version, device['name'], device['udid']))
    if not candidates:
        raise ValueError('No available Apple Watch Simulator runtime; install watchOS before validating the Watch app.')
    return max(candidates)[2]


def main():
    payload = json.loads(subprocess.check_output(['xcrun', 'simctl', 'list', '--json'], text=True))
    device = select_watch(payload)
    subprocess.run(['xcrun', 'simctl', 'boot', device], check=False)
    subprocess.run(['xcrun', 'simctl', 'bootstatus', device, '-b'], check=True)
    output = Path(os.environ['RUNNER_TEMP'])
    result = output / 'Watch-Recording.xcresult'
    command = ['xcodebuild', '-project', 'apps/ios/Doompile.xcodeproj', '-scheme', 'DoompileWatch',
               '-configuration', 'Debug', '-destination', 'platform=watchOS Simulator,id=' + device,
               '-derivedDataPath', str(output / 'Watch-DerivedData'), '-resultBundlePath', str(result),
               '-parallel-testing-enabled', 'NO', 'CODE_SIGNING_ALLOWED=YES', 'CODE_SIGN_IDENTITY=-', 'test']
    status = subprocess.run(command).returncode
    evidence = {'platform': 'watchos', 'simulator': device, 'source': os.environ.get('GITHUB_SHA'),
                'result': 'passed' if status == 0 else 'failed',
                'physicalDeviceTransferTested': False,
                'limitation': 'WCSession.transferFile requires paired physical devices; Simulator is not a transfer test.'}
    status = 1 if not result.exists() else status
    if result.exists():
        summary = subprocess.run(['xcrun', 'xcresulttool', 'get', 'test-results', 'summary', '--path', str(result)], capture_output=True, text=True)
        if summary.returncode != 0:
            status = 1
        if summary.returncode == 0:
            evidence['tests'] = json.loads(summary.stdout)
            if evidence['tests'].get('passedTests') != 2 or evidence['tests'].get('totalTestCount') != 2 or evidence['tests'].get('failedTests') != 0:
                status = 1
                evidence['result'] = 'failed'
    evidence['result'] = 'passed' if status == 0 else 'failed'
    (output / 'Watch-Recording.json').write_text(json.dumps(evidence, indent=2) + '\n')
    return status


if __name__ == '__main__':
    raise SystemExit(main())
