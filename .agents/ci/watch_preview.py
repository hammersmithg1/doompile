#!/usr/bin/env python3
"""Test manual Watch recording and actual native Smart Stack widget activation.

Both cases use a newly-created, owned Simulator. The host never launches a URL
or injects app behavior. Two strict passes are required for product evidence.
"""
import json
import importlib.util
import hashlib
import os
from pathlib import Path
import plistlib
import re
import subprocess
import time
import uuid
from urllib.parse import unquote, urlparse


APP_BUNDLE = 'app.doompile.watchkitapp'
PRODUCT_TESTS = ('testManualRecordAndFinish', 'testSmartStackWidgetColdLaunch')
WIDGET_DISCOVERY_ONLY = False
OCR_SPEC = importlib.util.spec_from_file_location('watch_ocr_host', Path(__file__).with_name('watch_ocr.py'))
OCR = importlib.util.module_from_spec(OCR_SPEC)
OCR_SPEC.loader.exec_module(OCR)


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


def lifecycle_command(evidence, stage, device, *arguments, check=True, timeout=15):
    """Retain bounded actual boot/cleanup output, including timed-out byte output."""
    started = time.monotonic()
    record = {'stage': stage, 'device': device, 'timeoutSeconds': timeout}
    def output(name, value):
        raw = value if isinstance(value, bytes) else (value or '').encode('utf-8')
        record[name] = raw[:8192].decode('utf-8', errors='replace')
        record[name + 'Bytes'] = len(raw)
        record[name + 'Truncated'] = len(raw) > 8192
    try:
        result = simctl(stage, device, *arguments, check=check, timeout=timeout)
        record.update({'outcome': 'completed', 'returnCode': result.returncode})
        output('stdout', result.stdout); output('stderr', result.stderr)
        return result
    except (OSError, subprocess.SubprocessError) as error:
        record.update({'outcome': 'timeout' if isinstance(error, subprocess.TimeoutExpired) else 'error',
                       'errorType': type(error).__name__, 'returnCode': getattr(error, 'returncode', None)})
        output('stdout', getattr(error, 'stdout', None)); output('stderr', getattr(error, 'stderr', None))
        raise
    finally:
        record['elapsedMs'] = round((time.monotonic() - started) * 1000, 3)
        evidence.setdefault('simulatorLifecycle', []).append(record)


def verify_host_help(output):
    """Verify installed Xcode's public command contracts before device mutation."""
    sections = []
    for command in ('create', 'boot', 'bootstatus', 'install', 'listapps', 'get_app_container', 'shutdown', 'delete'):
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
            for name, symbol in (('XCUIDevice.h', 'XCUIDeviceButtonHome'), ('XCUIScreen.h', 'mainScreen'), ('XCUICoordinate.h', 'thenHoldForDuration')):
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
    proof = {'widgetUIAPI': 'XCUIDevice.shared.press(.home); XCUIScreen.main.screenshot()', 'watchSimulatorSDK': version,
             'watchSimulatorSDKPath': str(sdk), 'installedHeaderDeclarations': declarations}
    with (output / 'Watch-Driver-Help.txt').open('a') as evidence:
        evidence.write('\n## Watch Simulator SDK API\n' + json.dumps(proof, indent=2) + '\n')
    return proof


def complete_watch_summary(summary):
    return (summary.get('passedTests') == len(PRODUCT_TESTS) and summary.get('totalTestCount') == len(PRODUCT_TESTS) and
            summary.get('failedTests') == 0 and summary.get('skippedTests', 0) == 0 and
            summary.get('expectedFailures', 0) == 0)


def prepare_xctestrun(products, device, system_bundle, ocr_nonce):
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
        'DOOMPILE_WATCH_SYSTEM_BUNDLE': system_bundle, 'DOOMPILE_WATCH_OCR_NONCE': ocr_nonce,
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


def app_intents_metadata(app):
    """Inspect actual compiler output for the known Apple 90626 constraint."""
    path = app / 'Metadata.appintents/extract.actionsdata'
    with path.open('rb') as stream:
        data = stream.read(1024 * 1024 + 1)
    if len(data) > 1024 * 1024:
        raise ValueError('Watch AppIntent metadata exceeds 1 MiB')
    metadata = json.loads(data)
    actions = metadata.get('actions') if isinstance(metadata, dict) else None
    intent = actions.get('StartMeetingRecordingIntent') if isinstance(actions, dict) else None
    if not isinstance(intent, dict) or intent.get('identifier') != 'StartMeetingRecordingIntent' or intent.get('openAppWhenRun') is not True:
        raise ValueError('Watch recording AppIntent identity/openAppWhenRun is missing')
    title = intent.get('title')
    description = intent.get('descriptionMetadata')
    description = description.get('descriptionText') if isinstance(description, dict) else None
    description = description.get('key') if isinstance(description, dict) else None
    if not isinstance(title, dict) or title.get('key') != 'Записать встречу' or not isinstance(description, str) or not description.strip():
        raise ValueError('Watch recording AppIntent title/description is missing')
    if 'apple' in description.casefold():
        raise ValueError('Watch AppIntent description contains the Apple-reserved word (90626)')
    return {'fileSHA256': hashlib.sha256(data).hexdigest(), 'identifier': intent['identifier'],
            'title': title['key'], 'description': description, 'openAppWhenRun': True,
            'reservedAppleWordAbsent': True}


def app_privacy(app):
    """Verify the actual executable bundle owns its required-reason manifest."""
    path = app / 'PrivacyInfo.xcprivacy'
    data = path.read_bytes()
    manifest = plistlib.loads(data)
    expected = plistlib.loads((Path(__file__).resolve().parents[2] /
        'apps/watch/DoompileWatch/PrivacyInfo.xcprivacy').read_bytes())
    entries = manifest.get('NSPrivacyAccessedAPITypes', []) if isinstance(manifest, dict) else []
    if not isinstance(entries, list):
        raise ValueError('Actual Watch privacy API declarations must be a list containing CA92.1')
    defaults = [entry for entry in entries if isinstance(entry, dict) and
                entry.get('NSPrivacyAccessedAPIType') == 'NSPrivacyAccessedAPICategoryUserDefaults']
    if (len(defaults) != 1 or defaults[0].get('NSPrivacyAccessedAPITypeReasons') != ['CA92.1'] or
            manifest != expected):
        raise ValueError('Actual Watch privacy manifest is missing the app-owned UserDefaults CA92.1 declaration')
    return {'fileSHA256': hashlib.sha256(data).hexdigest(), 'semanticMatchesSource': True,
            'userDefaultsReasons': defaults[0]['NSPrivacyAccessedAPITypeReasons']}


def runtime_shell_metadata(runtime, applications):
    """Read bounded public bundle metadata inside the selected Watch runtime."""
    if not isinstance(runtime, dict) or not runtime.get('isAvailable') or not runtime.get('name', '').startswith('watchOS'):
        return [], {'error': 'No available selected Watch runtime metadata'}
    bundle = runtime.get('bundlePath')
    if bundle:
        bundle = Path(bundle)
        if not bundle.is_absolute() or not bundle.is_dir():
            raise ValueError('Selected Watch runtime bundle path is unavailable')
        root = bundle / 'Contents/Resources/RuntimeRoot'
        source = 'selected simctl runtime bundlePath'
    else:
        roots = set()
        for record in applications.values():
            if not isinstance(record, dict) or record.get('ApplicationType') != 'System':
                continue
            value = record.get('Path')
            if not isinstance(value, str) or not Path(value).is_absolute():
                continue
            for parent in Path(value).parents:
                if parent.name == 'RuntimeRoot' and parent.parent.name == 'Resources' and parent.parent.parent.name == 'Contents' and parent.parent.parent.parent.suffix == '.simruntime':
                    roots.add(parent)
        if len(roots) != 1:
            raise ValueError('No unique actual runtime root in owned Watch application inventory')
        root = roots.pop()
        source = 'actual owned-device System application paths'
    if not root.is_dir():
        raise ValueError('Actual selected Watch runtime root is missing')
    core = root / 'System/Library/CoreServices'
    evidence = {'source': source, 'runtimeIdentifier': runtime.get('identifier'), 'runtimeRoot': str(root),
                'coreServices': str(core), 'maxBundles': 128, 'maxInfoBytes': 65536, 'bundles': []}
    if not core.is_dir() or not core.resolve().is_relative_to(root.resolve()):
        raise ValueError('Selected runtime CoreServices directory is unavailable')
    bundles = [path for path in core.iterdir() if path.suffix == '.app']
    if len(bundles) > 128:
        raise ValueError('Selected runtime bundle scan exceeds bounded count')
    candidates = []
    for app in sorted(bundles):
        info = app / 'Info.plist'
        if app.is_symlink() or info.is_symlink() or not app.resolve().is_relative_to(root.resolve()) or not info.is_file():
            continue
        if info.stat().st_size > 65536:
            raise ValueError('Selected runtime bundle Info exceeds bounded size')
        data = info.read_bytes(); record = plistlib.loads(data)
        names = [app.stem, record.get('CFBundleExecutable'), record.get('CFBundleName')]
        if not any(isinstance(name, str) and name.casefold() == 'carousel' for name in names):
            continue
        identifier = record.get('CFBundleIdentifier', '')
        if not isinstance(identifier, str) or not re.fullmatch(r'[A-Za-z0-9.-]+', identifier):
            raise ValueError('Actual runtime Watch shell has invalid bundle identity')
        observed = {'bundle': str(app), 'infoSHA256': hashlib.sha256(data).hexdigest(), 'metadata': record}
        evidence['bundles'].append(observed)
        candidates.append({'bundleIdentifier': identifier, **observed})
    return candidates, evidence


def system_inventory(text, output, runtime=None):
    """Identify the actual installed Watch shell; never guess a bundle ID."""
    (output / 'Watch-System-Inventory.raw.txt').write_text(text)
    try:
        applications = json.loads(text)
    except ValueError:
        try:
            applications = plistlib.loads(text.encode())
        except ValueError:
            converted = subprocess.run(['plutil', '-convert', 'json', '-o', '-', '-'], input=text,
                                       capture_output=True, text=True, check=True, timeout=15)
            applications = json.loads(converted.stdout)
    if not isinstance(applications, dict):
        raise ValueError('Installed application inventory is not a dictionary')
    candidates = []
    for identifier, record in applications.items():
        if not isinstance(record, dict) or not isinstance(identifier, str):
            continue
        bundle = record.get('Bundle', '')
        path_name = Path(unquote(urlparse(bundle).path)).stem if isinstance(bundle, str) else ''
        names = [record.get('CFBundleExecutable'), record.get('CFBundleName'), path_name]
        if any(isinstance(name, str) and name.casefold() == 'carousel' for name in names):
            if not re.fullmatch(r'[A-Za-z0-9.-]+', identifier) or record.get('CFBundleIdentifier', identifier) != identifier:
                raise ValueError('Installed Watch shell has inconsistent bundle identity')
            candidates.append({'bundleIdentifier': identifier, 'metadata': record})
    inventory = {'applications': applications, 'registeredShellCandidates': list(candidates),
                 'selectionRule': 'Unique actual Carousel metadata from registered apps or the selected runtime CoreServices bundles; no hardcoded bundle identifier.'}
    try:
        if not candidates:
            candidates, runtime_evidence = runtime_shell_metadata(runtime, applications)
            inventory['runtimeBundleMetadata'] = runtime_evidence
        inventory['shellCandidates'] = candidates
    except (ValueError, OSError) as error:
        inventory['runtimeDiscoveryError'] = str(error)
        raise
    finally:
        (output / 'Watch-System-Inventory.json').write_text(json.dumps(inventory, indent=2, default=str) + '\n')
    if len(candidates) != 1:
        raise ValueError('No unique Watch shell in actual installed inventory/runtime; inspect diagnostic inventory')
    return candidates[0]['bundleIdentifier']


def main():
    output = Path(os.environ['RUNNER_TEMP'])
    result = output / 'Watch-Recording.xcresult'
    evidence = {'platform': 'watchos', 'source': os.environ.get('GITHUB_SHA'), 'result': 'failed',
                'physicalDeviceTransferTested': False, 'requiredProductTests': list(PRODUCT_TESTS),
                'diagnosticsOnly': WIDGET_DISCOVERY_ONLY, 'releaseProof': False,
                'unverifiedCoverage': ['Generic default-app URL routing', 'Incoming account-context application during recording', 'Physical paired-device transfer/battery behavior', 'Real Smart Stack widget cold tap'],
                'limitation': 'WCSession.transferFile requires paired physical devices; Simulator is not a transfer test.'}
    device = None
    ocr_worker = None
    status = 1
    try:
        evidence['hostContracts'] = verify_host_help(output)
        ocr_binary = OCR.compile_helper(output)
        payload = json.loads(simctl('list', '--json').stdout)
        kind, runtime = watch_template(payload)
        scope = str(uuid.uuid4())
        created = simctl('create', 'Doompile-Recording-' + scope, kind, runtime).stdout.strip()
        if not valid_uuid(created):
            raise ValueError('simctl did not return a new owned Simulator UUID')
        device = created
        evidence.update({'simulator': device, 'ownedSimulator': True, 'runtime': runtime, 'deviceType': kind})
        lifecycle_command(evidence, 'boot', device)
        lifecycle_command(evidence, 'bootstatus', device, '-b', timeout=120)
        derived = output / 'Watch-DerivedData'
        common = ['xcodebuild', '-project', 'apps/ios/Doompile.xcodeproj', '-scheme', 'DoompileWatch',
                  '-configuration', 'Debug', '-destination', 'platform=watchOS Simulator,id=' + device,
                  '-derivedDataPath', str(derived), '-parallel-testing-enabled', 'NO',
                  'CODE_SIGNING_ALLOWED=YES', 'CODE_SIGN_IDENTITY=-']
        status = subprocess.run([*common, 'build-for-testing'], timeout=300).returncode
        if status == 0:
            products = derived / 'Build/Products'
            app = products / 'Debug-watchsimulator/DoompileWatch.app'
            evidence['builtURLTypes'] = app_url_types(app)
            evidence['builtPrivacyManifest'] = app_privacy(app)
            evidence['builtAppIntentMetadata'] = app_intents_metadata(app)
            simctl('install', device, str(app), timeout=30)
            system_bundle = system_inventory(simctl('listapps', device, timeout=15).stdout, output,
                                             next(value for value in payload['runtimes'] if value['identifier'] == runtime))
            evidence['systemBundleIdentifier'] = system_bundle
            run, runner_bundle, checked_app = prepare_xctestrun(products, device, system_bundle, scope)
            if checked_app != app.resolve():
                raise ValueError('Widget UI runner targets a different built app')
            evidence['runnerBundleIdentifier'] = runner_bundle
            installed = Path(simctl('get_app_container', device, APP_BUNDLE, 'app', timeout=5).stdout.strip())
            if not installed.is_absolute() or not installed.is_dir():
                raise ValueError('Missing actual installed Watch application container')
            evidence['installedURLTypes'] = app_url_types(installed)
            evidence['installedPrivacyManifest'] = app_privacy(installed)
            evidence['installedAppIntentMetadata'] = app_intents_metadata(installed)
            if evidence['builtAppIntentMetadata']['fileSHA256'] != evidence['installedAppIntentMetadata']['fileSHA256']:
                raise ValueError('Installed Watch AppIntent metadata differs from the actual build')
            evidence['watchUITestCompiledForWatchSimulator'] = True
            selected_tests = ('testSmartStackWidgetColdLaunch',) if WIDGET_DISCOVERY_ONLY else PRODUCT_TESTS
            evidence['selectedTests'] = list(selected_tests)
            command = ['xcodebuild', 'test-without-building', '-xctestrun', str(run),
                       '-destination', 'platform=watchOS Simulator,id=' + device, '-resultBundlePath', str(result),
                       '-parallel-testing-enabled', 'NO',
                       *['-only-testing:DoompileWatchUITests/WatchUITests/' + name for name in selected_tests]]
            # Keep simulator startup/build worker-free. Warm the same process
            # on real fixtures only once the actual installed app is verified.
            ocr_worker, ocr_evidence, ocr_proof = OCR.preflight(output, ocr_binary)
            evidence['ocrHostPreflight'] = ocr_proof
            service = OCR.OCRService(device, runner_bundle, scope, ocr_worker, ocr_evidence, simctl)
            try:
                status = OCR.run_tests(command, service)
            finally:
                evidence['actualOCRRequests'] = len(service.cache)
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        evidence['driverError'] = str(error)
        status = 1
    finally:
        if ocr_worker is not None:
            try:
                ocr_worker.close()
            except (ValueError, OSError, subprocess.SubprocessError) as error:
                evidence['ocrWorkerCleanupError'] = type(error).__name__
                status = 1
            finally:
                evidence['ocrWorker'] = ocr_worker.proof()
        if device is not None:
            try:
                lifecycle_command(evidence, 'shutdown', device, check=False, timeout=20)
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
    if WIDGET_DISCOVERY_ONLY:
        status = 1
    evidence['releaseProof'] = status == 0
    if evidence['releaseProof']:
        evidence['unverifiedCoverage'].remove('Real Smart Stack widget cold tap')
        evidence['verifiedCoverage'] = ['Manual recording/finalized AAC/restart', 'Real Smart Stack widget cold recording/finalized AAC/painted restart']
    evidence['result'] = 'passed' if status == 0 else 'failed'
    (output / 'Watch-Recording.json').write_text(json.dumps(evidence, indent=2) + '\n')
    return status


if __name__ == '__main__':
    raise SystemExit(main())
