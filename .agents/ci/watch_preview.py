#!/usr/bin/env python3
"""Test independent recording and public XCTest system URL delivery on Watch.

Every case uses a newly-created, owned Simulator. URL delivery stays inside
XCUIAutomation; the host never launches a URL or injects app behavior.
"""
import json
import hashlib
import os
from pathlib import Path
import plistlib
import re
import subprocess
import uuid


APP_BUNDLE = 'app.doompile.watchkitapp'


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
    for command in ('create', 'boot', 'bootstatus', 'install', 'get_app_container', 'shutdown', 'delete'):
        result = simctl('help', command)
        text = result.stdout + result.stderr
        sections.append('## ' + command + '\n' + text)
        (output / 'Watch-Driver-Help.txt').write_text('\n'.join(sections))
        if command not in text.casefold():
            raise ValueError('Missing installed simctl help for ' + command)
    manual = subprocess.run(['man', '-P', 'cat', 'xcodebuild.xctestrun'], check=True, timeout=15, capture_output=True, text=True)
    manual_text = re.sub(r'.\x08', '', manual.stdout)
    sections.append('## xcodebuild.xctestrun\n' + manual_text)
    (output / 'Watch-Driver-Help.txt').write_text('\n'.join(sections))
    if 'TestingEnvironmentVariables' not in manual_text:
        raise ValueError('Installed xctestrun manual is missing runner environment support')
    return {'verifiedBeforeDeviceMutation': True, 'runnerEnvironmentKey': 'TestingEnvironmentVariables',
            'xctestrunManualVerified': True, **sdk_system_api(output)}


def sdk_system_api(output):
    """Capture real SDK declarations when present; the Watch build proves API use."""
    def selected(flag):
        return subprocess.run(['xcrun', '--sdk', 'watchsimulator', flag], check=True, timeout=15,
                              capture_output=True, text=True).stdout.strip()
    sdk = Path(selected('--show-sdk-path'))
    platform = Path(selected('--show-sdk-platform-path'))
    version = selected('--show-sdk-version')
    declarations = []
    for base in (platform / 'Developer/Library/Frameworks', sdk / 'Developer/Library/Frameworks'):
        for framework in ('XCUIAutomation.framework', 'XCTest.framework'):
            for name, symbol in (('XCUISystem.h', 'openURL:'), ('XCUIDevice.h', 'system')):
                header = base / framework / 'Headers' / name
                if not header.is_file():
                    continue
                lines = header.read_text().splitlines()
                snippets = []
                for index, line in enumerate(lines):
                    if symbol in line and not line.strip().startswith('*'):
                        snippets.extend(lines[max(0, index - 2):index + 3])
                snippets.extend(line for line in lines if '@interface XCUISystem' in line or 'SWIFT_UI_ACTOR' in line)
                if snippets:
                    declarations.append({'header': str(header), 'declaration': '\n'.join(snippets)[:2048]})
    proof = {'systemURLAPI': 'XCUIDevice.shared.system.open(URL)', 'watchSimulatorSDK': version,
             'watchSimulatorSDKPath': str(sdk), 'installedHeaderDeclarations': declarations}
    with (output / 'Watch-Driver-Help.txt').open('a') as evidence:
        evidence.write('\n## Watch Simulator SDK API\n' + json.dumps(proof, indent=2) + '\n')
    return proof


def complete_watch_summary(summary):
    return (summary.get('passedTests') == 3 and summary.get('totalTestCount') == 3 and
            summary.get('failedTests') == 0 and summary.get('skippedTests', 0) == 0 and
            summary.get('expectedFailures', 0) == 0)


def prepare_xctestrun(products, device, context_scope, context_owner):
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
        'DOOMPILE_WATCH_REVIEW_OWNED_DEVICE': device,
        'DOOMPILE_WATCH_CONTEXT_SCOPE': context_scope, 'DOOMPILE_WATCH_CONTEXT_OWNER': context_owner,
    })
    destination = products / 'Watch-System-Driver.xctestrun'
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


def context_journal_proof(container, scope, owner, output):
    """Read only the host-owned context scope, without UI-runner sandbox access."""
    if not valid_uuid(scope) or not valid_uuid(owner) or not container.is_absolute():
        raise ValueError('Invalid owned context proof scope')
    directory = container / 'Library/Application Support' / ('DoompileRecordings-Review-' + scope)
    proof = {'scope': scope, 'expectedOwner': owner, 'verified': False, 'journals': [], 'files': []}
    if not directory.is_dir() or directory.is_symlink() or not directory.resolve().is_relative_to(container.resolve()):
        proof['error'] = 'Context recording directory was not retained'; return proof
    files = sorted(directory.iterdir())
    if len(files) > 8:
        proof['error'] = 'Unexpected context file count'; return proof
    destination = output / 'Watch-Context-Proof'; destination.mkdir(exist_ok=True)
    journal_data = []
    for path in files:
        if path.suffix not in ('.json', '.m4a') or not valid_uuid(path.stem) or path.is_symlink() or not path.is_file():
            proof['error'] = 'Invalid file in owned context recording scope'; return proof
        limit = 65536 if path.suffix == '.json' else 1024 * 1024
        if path.stat().st_size > limit:
            proof['error'] = 'Context proof file exceeds bounded size'; return proof
        data = path.read_bytes()
        (destination / path.name).write_bytes(data)
        proof['files'].append({'name': path.name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
        if path.suffix == '.json':
            journal_data.append((path, data))
    for path, data in journal_data:
        try:
            record = json.loads(data)
        except ValueError:
            proof['error'] = 'Context journal is not valid JSON'; return proof
        if not isinstance(record, dict) or record.get('id') != path.stem:
            proof['error'] = 'Context journal identity mismatch'; return proof
        proof['journals'].append(record)
    if any(not isinstance(record.get('startedAt'), str) or not record['startedAt'] for record in proof['journals']):
        proof['error'] = 'Context recording is missing its start timestamp'; return proof
    records = sorted(proof['journals'], key=lambda record: record['startedAt'])
    if len(records) != 2 or len(files) != 4 or not records[0].get('startedAt') or records[0]['startedAt'] >= records[1].get('startedAt', ''):
        proof['error'] = 'Expected exactly two successive real context recordings'; return proof
    for record in records:
        audio = directory / (record['id'] + '.m4a')
        if (record.get('status') != 'ready' or record.get('playable') is not True or
                type(record.get('durationMs')) is not int or record['durationMs'] < 2000 or
                type(record.get('bytes')) is not int or not audio.is_file() or audio.stat().st_size <= 0 or record['bytes'] != audio.stat().st_size):
            proof['error'] = 'Context recording is not finalized/playable with actual duration and bytes'; return proof
    if records[0].get('userId') or records[0].get('apiOrigin'):
        proof['error'] = 'The original unassigned capture was retroactively claimed'; return proof
    if records[1].get('userId') != owner or records[1].get('apiOrigin') != 'https://watch-review.invalid':
        proof['error'] = 'The incoming account context did not apply to the next real capture'; return proof
    proof['verified'] = True
    return proof


def main():
    output = Path(os.environ['RUNNER_TEMP'])
    result = output / 'Watch-Recording.xcresult'
    evidence = {'platform': 'watchos', 'source': os.environ.get('GITHUB_SHA'), 'result': 'failed',
                'physicalDeviceTransferTested': False,
                'limitation': 'WCSession.transferFile requires paired physical devices; Simulator is not a transfer test.'}
    device = None
    context_scope, context_owner = str(uuid.uuid4()), str(uuid.uuid4())
    status = 1
    try:
        evidence['hostContracts'] = verify_host_help(output)
        payload = json.loads(simctl('list', '--json').stdout)
        kind, runtime = watch_template(payload)
        scope = str(uuid.uuid4())
        created = simctl('create', 'Doompile-Recording-' + scope, kind, runtime).stdout.strip()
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
            run, runner_bundle, app = prepare_xctestrun(derived / 'Build/Products', device, context_scope, context_owner)
            evidence['runnerBundleIdentifier'] = runner_bundle
            evidence['builtURLTypes'] = app_url_types(app)
            simctl('install', device, str(app), timeout=30)
            installed = Path(simctl('get_app_container', device, APP_BUNDLE, 'app', timeout=5).stdout.strip())
            if not installed.is_absolute() or not installed.is_dir():
                raise ValueError('Missing actual installed Watch application container')
            evidence['installedURLTypes'] = app_url_types(installed)
            evidence['systemURLAPICompiledForWatchSimulator'] = True
            command = ['xcodebuild', 'test-without-building', '-xctestrun', str(run),
                       '-destination', 'platform=watchOS Simulator,id=' + device, '-resultBundlePath', str(result),
                       '-parallel-testing-enabled', 'NO']
            status = subprocess.run(command, timeout=360).returncode
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        evidence['driverError'] = str(error)
        status = 1
    finally:
        if device is not None:
            try:
                container = Path(simctl('get_app_container', device, APP_BUNDLE, 'data', timeout=5).stdout.strip())
                if not container.is_absolute() or device.lower() not in {part.lower() for part in container.parts}:
                    raise ValueError('Context data container is outside the owned Simulator')
                evidence['contextProof'] = context_journal_proof(container, context_scope, context_owner, output)
                if not evidence['contextProof']['verified']:
                    status = 1
            except (ValueError, OSError, subprocess.SubprocessError) as error:
                evidence['contextProof'] = {'verified': False, 'error': str(error)}
                status = 1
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
            if not complete_watch_summary(evidence['tests']):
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
