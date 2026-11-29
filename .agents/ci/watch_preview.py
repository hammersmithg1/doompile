#!/usr/bin/env python3
"""Test real Watch recording with URL delivery owned by the Simulator host.

The driver uses only a newly-created Simulator. IPC lives in the XCTest runner's
Documents directory; neither recording data nor app hooks carry host commands.
"""
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import time
import uuid


APP_BUNDLE = 'app.doompile.watchkitapp'
IPC_FOLDER = 'DoompileWatchDriver'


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


def watch_template(payload):
    selected = select_watch(payload)
    for runtime, devices in payload['devices'].items():
        for device in devices:
            if device['udid'] == selected:
                kind = device.get('deviceTypeIdentifier')
                if not kind or kind not in {item['identifier'] for item in payload['devicetypes']}:
                    raise ValueError('Selected Watch is missing an installed device type identifier')
                return kind, runtime
    raise ValueError('Selected Watch disappeared from Simulator inventory')


def valid_uuid(value):
    try:
        return isinstance(value, str) and str(uuid.UUID(value)) == value.lower()
    except (ValueError, AttributeError):
        return False


def simctl(*arguments, check=True, timeout=15):
    return subprocess.run(['xcrun', 'simctl', *arguments], check=check, timeout=timeout, capture_output=True, text=True)


def verify_host_help(output):
    """Verify installed Xcode's public command contracts before device mutation."""
    sections = []
    openurl_help = None
    for command in ('create', 'boot', 'bootstatus', 'install', 'openurl', 'get_app_container', 'shutdown', 'delete'):
        result = simctl('help', command)
        text = result.stdout + result.stderr
        sections.append('## ' + command + '\n' + text)
        (output / 'Watch-Driver-Help.txt').write_text('\n'.join(sections))
        if command not in text.casefold():
            raise ValueError('Missing installed simctl help for ' + command)
        if command == 'openurl':
            openurl_help = text
            if not all(part in text.casefold() for part in ('<device>', '<url>')):
                raise ValueError('Unexpected installed simctl openurl contract')
    manual = subprocess.run(['man', '-P', 'cat', 'xcodebuild.xctestrun'], check=True, timeout=15, capture_output=True, text=True)
    manual_text = re.sub(r'.\x08', '', manual.stdout)
    sections.append('## xcodebuild.xctestrun\n' + manual_text)
    (output / 'Watch-Driver-Help.txt').write_text('\n'.join(sections))
    if 'TestingEnvironmentVariables' not in manual_text:
        raise ValueError('Installed xctestrun manual is missing runner environment support')
    return {'verifiedBeforeDeviceMutation': True, 'openurlHelp': openurl_help,
            'runnerEnvironmentKey': 'TestingEnvironmentVariables', 'xctestrunManualVerified': True}


def prepare_xctestrun(products, nonce, device):
    runs = list(products.glob('*.xctestrun'))
    if len(runs) != 1:
        raise ValueError('Expected exactly one built Watch xctestrun')
    data = plistlib.loads(runs[0].read_bytes())
    targets = []
    def walk(value):
        if isinstance(value, dict):
            if 'TestBundlePath' in value:
                targets.append(value)
            for child in value.values():
                walk(child)
        elif isinstance(value, list):
            for child in value:
                walk(child)
    walk(data)
    if len(targets) != 1:
        raise ValueError('Expected exactly one Watch UITest runner')
    target = targets[0]
    def product_path(key):
        value = target.get(key, '')
        if not isinstance(value, str):
            raise ValueError('Missing built XCTest product path')
        resolved = Path(value.replace('__TESTROOT__', str(products))).resolve()
        if not resolved.is_relative_to(products.resolve()) or not resolved.is_dir():
            raise ValueError('XCTest product is outside the owned build products')
        return resolved
    runner = product_path('TestHostPath')
    app = product_path('UITargetAppPath')
    runner_id = plistlib.loads((runner / 'Info.plist').read_bytes())['CFBundleIdentifier']
    app_id = plistlib.loads((app / 'Info.plist').read_bytes())['CFBundleIdentifier']
    if app_id != APP_BUNDLE or not runner_id.startswith(APP_BUNDLE + '.') or not runner_id.endswith('.xctrunner'):
        raise ValueError('Unexpected built Watch app/runner bundle identities')
    target.setdefault('TestingEnvironmentVariables', {}).update({
        'DOOMPILE_WATCH_DRIVER_NONCE': nonce, 'DOOMPILE_WATCH_DRIVER_DEVICE': device,
    })
    destination = products / 'Watch-Host-Driver.xctestrun'
    destination.write_bytes(plistlib.dumps(data))
    return destination, runner_id, app


def app_url_types(app):
    """Read the real built/installed Info, not the source generator template."""
    info = plistlib.loads((app / 'Info.plist').read_bytes())
    if info.get('CFBundleIdentifier') != APP_BUNDLE:
        raise ValueError('Unexpected Watch app metadata identity')
    types = info.get('CFBundleURLTypes')
    if not isinstance(types, list) or not all(isinstance(value, dict) for value in types):
        raise ValueError('Watch app metadata is missing URL types')
    return types


def bounded_output(value):
    if isinstance(value, bytes):
        value = value.decode('utf-8', errors='replace')
    return value[:4096] if isinstance(value, str) else ''


class URLDriver:
    def __init__(self, device, runner_bundle, nonce):
        if not valid_uuid(device) or not valid_uuid(nonce):
            raise ValueError('Driver requires an owned Simulator and nonce UUID')
        self.device, self.runner_bundle, self.nonce = device, runner_bundle, nonce
        self.folder = None
        self.responses = {}
        self.actions = []
        self.attempts = []

    def locate(self):
        result = simctl('get_app_container', self.device, self.runner_bundle, 'data', check=False, timeout=5)
        if result.returncode != 0:
            return False
        container = Path(result.stdout.strip())
        if not container.is_absolute() or not container.is_dir() or container.is_symlink():
            raise ValueError('Invalid actual XCTest runner data container')
        folder = container / 'Documents' / IPC_FOLDER
        if folder.is_symlink() or (folder.parent.exists() and folder.parent.is_symlink()):
            raise ValueError('Runner IPC cannot use symbolic links')
        self.folder = folder
        return True

    def handle(self, request):
        if not isinstance(request, dict) or set(request) - {'schema', 'nonce', 'requestID', 'action', 'owner'}:
            raise ValueError('Invalid Watch host request schema')
        if type(request.get('schema')) is not int or request.get('schema') != 1 or request.get('nonce') != self.nonce or not valid_uuid(request.get('requestID')):
            raise ValueError('Watch host request authentication failed')
        request_id = request['requestID']
        if request_id in self.responses:
            previous, response = self.responses[request_id]
            if previous != request:
                raise ValueError('Watch host request ID reused for different content')
            return response
        action = request.get('action')
        if action == 'record' and 'owner' not in request:
            url = 'doompile-watch://record'
        elif action == 'review-account' and valid_uuid(request.get('owner')):
            url = 'doompile-watch://review-account?owner=' + request['owner'].lower()
        else:
            raise ValueError('Watch host action is not allowed')
        if action in self.actions:
            raise ValueError('Watch host action was already delivered')
        try:
            result = simctl('openurl', self.device, url, check=False, timeout=10)
            attempt = {'action': action, 'requestID': request_id, 'returnCode': result.returncode,
                       'timedOut': False, 'stdout': bounded_output(getattr(result, 'stdout', '')),
                       'stderr': bounded_output(getattr(result, 'stderr', ''))}
        except subprocess.TimeoutExpired as error:
            attempt = {'action': action, 'requestID': request_id, 'returnCode': None, 'timedOut': True,
                       'stdout': bounded_output(error.stdout), 'stderr': bounded_output(error.stderr)}
        self.attempts.append(attempt)
        response = {'schema': 1, 'nonce': self.nonce, 'requestID': request_id,
                    'ok': not attempt['timedOut'] and attempt['returnCode'] == 0}
        if not response['ok']:
            reason = 'timed out' if attempt['timedOut'] else 'failed with status ' + str(attempt['returnCode'])
            diagnostic = (attempt['stderr'] or attempt['stdout'])[:2048]
            response['error'] = 'simctl openurl ' + reason + (': ' + diagnostic if diagnostic else '')
        else:
            self.actions.append(action)
        self.responses[request_id] = (request, response)
        print(json.dumps({'watchHostAction': action, 'accepted': response['ok'],
                          'simulator': self.device, **attempt}), flush=True)
        return response

    def poll(self):
        if self.folder is None:
            return
        if self.folder.is_symlink() or self.folder.parent.is_symlink():
            raise ValueError('Runner IPC cannot use symbolic links')
        requests = list(self.folder.glob('request-*.json'))
        if len(requests) > 2:
            raise ValueError('Too many Watch host requests')
        for request_path in requests:
            request_id = request_path.stem.removeprefix('request-')
            if not valid_uuid(request_id) or request_path.is_symlink() or request_path.stat().st_size > 4096:
                raise ValueError('Invalid Watch host request file')
            request = json.loads(request_path.read_text())
            if not isinstance(request, dict) or request.get('requestID') != request_id:
                raise ValueError('Watch host request file and payload identity differ')
            response = self.handle(request)
            response_path = self.folder / ('response-' + request_id + '.json')
            if response_path.is_symlink():
                raise ValueError('Invalid Watch host response file')
            if response_path.exists() and response_path.read_text() == json.dumps(response):
                continue
            temporary = self.folder / ('response-' + request_id + '.tmp')
            if temporary.is_symlink():
                raise ValueError('Invalid Watch host temporary file')
            temporary.write_text(json.dumps(response))
            temporary.replace(response_path)


def run_tests(command, driver):
    process = subprocess.Popen(command)
    start = time.monotonic()
    next_lookup = start
    try:
        while process.poll() is None:
            elapsed = time.monotonic() - start
            if elapsed > 360:
                raise TimeoutError('Watch test host exceeded its bounded runtime')
            if driver.folder is None and time.monotonic() >= next_lookup:
                driver.locate()
                next_lookup = time.monotonic() + 1
                if driver.folder is None and elapsed > 90:
                    raise TimeoutError('Actual Watch UITest runner container was not installed')
            driver.poll()
            time.sleep(0.2)
        return process.returncode
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill(); process.wait(timeout=10)


def main():
    output = Path(os.environ['RUNNER_TEMP'])
    result = output / 'Watch-Recording.xcresult'
    evidence = {'platform': 'watchos', 'source': os.environ.get('GITHUB_SHA'), 'result': 'failed',
                'physicalDeviceTransferTested': False,
                'limitation': 'WCSession.transferFile requires paired physical devices; Simulator is not a transfer test.'}
    device = None
    status = 1
    try:
        evidence['hostContracts'] = verify_host_help(output)
        payload = json.loads(simctl('list', '--json').stdout)
        kind, runtime = watch_template(payload)
        nonce = str(uuid.uuid4())
        created = simctl('create', 'Doompile-Recording-' + nonce, kind, runtime).stdout.strip()
        if not valid_uuid(created):
            raise ValueError('simctl did not return a new owned Simulator UUID')
        device = created
        evidence.update({'simulator': device, 'ownedSimulator': True, 'runtime': runtime, 'deviceType': kind})
        simctl('boot', device)
        simctl('bootstatus', device, '-b', timeout=120)
        derived = output / 'Watch-DerivedData'
        common = ['xcodebuild', '-project', 'apps/ios/Doompile.xcodeproj', '-scheme', 'DoompileWatch',
                  '-configuration', 'Debug', '-destination', 'platform=watchOS Simulator,id=' + device,
                  '-derivedDataPath', str(derived), '-parallel-testing-enabled', 'NO',
                  'CODE_SIGNING_ALLOWED=YES', 'CODE_SIGN_IDENTITY=-']
        status = subprocess.run([*common, 'build-for-testing'], timeout=300).returncode
        if status == 0:
            run, runner_bundle, app = prepare_xctestrun(derived / 'Build/Products', nonce, device)
            evidence['runnerBundleIdentifier'] = runner_bundle
            evidence['builtURLTypes'] = app_url_types(app)
            simctl('install', device, str(app), timeout=30)
            installed = Path(simctl('get_app_container', device, APP_BUNDLE, 'app', timeout=5).stdout.strip())
            if not installed.is_absolute() or not installed.is_dir():
                raise ValueError('Missing actual installed Watch application container')
            evidence['installedURLTypes'] = app_url_types(installed)
            driver = URLDriver(device, runner_bundle, nonce)
            command = ['xcodebuild', 'test-without-building', '-xctestrun', str(run),
                       '-destination', 'platform=watchOS Simulator,id=' + device, '-resultBundlePath', str(result),
                       '-parallel-testing-enabled', 'NO']
            try:
                status = run_tests(command, driver)
            finally:
                evidence['hostURLActions'] = driver.actions
                evidence['hostURLAttempts'] = driver.attempts
            if set(driver.actions) != {'record', 'review-account'}:
                status = 1
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        evidence['driverError'] = str(error)
        status = 1
    finally:
        if device is not None:
            try:
                simctl('shutdown', device, check=False, timeout=20)
            except (OSError, subprocess.SubprocessError) as error:
                evidence['shutdownError'] = str(error)
            try:
                deleted = simctl('delete', device, check=False, timeout=20)
                evidence['ownedSimulatorDeleted'] = deleted.returncode == 0
            except (OSError, subprocess.SubprocessError) as error:
                evidence['deleteError'] = str(error)
                evidence['ownedSimulatorDeleted'] = False
            if not evidence['ownedSimulatorDeleted']:
                status = 1
    if result.exists():
        summary = subprocess.run(['xcrun', 'xcresulttool', 'get', 'test-results', 'summary', '--path', str(result)], capture_output=True, text=True)
        if summary.returncode == 0:
            evidence['tests'] = json.loads(summary.stdout)
            if evidence['tests'].get('passedTests') != 2 or evidence['tests'].get('totalTestCount') != 2 or evidence['tests'].get('failedTests') != 0:
                status = 1
        else:
            status = 1
    else:
        status = 1
    evidence['result'] = 'passed' if status == 0 else 'failed'
    (output / 'Watch-Recording.json').write_text(json.dumps(evidence, indent=2) + '\n')
    return status


if __name__ == '__main__':
    raise SystemExit(main())
