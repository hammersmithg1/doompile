#!/usr/bin/env python3
"""Bounded public Simulator setup and independent evidence for Safari previews."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import plistlib
import re
import signal
import stat
import subprocess
import time
import uuid

SAFARI = 'com.apple.mobilesafari'
SETTINGS = 'com.apple.Preferences'
RUNNER = 'app.doompile.uitests.xctrunner'
APPEARANCE_PREFIX = 'doompile-safari-appearance-'
LOG_LIMIT = 128 * 1024
LAUNCH_PREDICATE = ('(process == "MobileSafari" OR process == "SpringBoard" OR process == "runningboardd" '
                    'OR process == "launchd_sim") AND (eventMessage CONTAINS[c] "com.apple.mobilesafari" '
                    'OR eventMessage CONTAINS[c] "MobileSafari" OR eventMessage CONTAINS[c] "FBSOpenApplication")')


def command(arguments, deadline, *, reserve=0, maximum=None):
    remaining = deadline - time.monotonic() - reserve
    if remaining <= 0:
        return {'exitCode': None, 'timedOut': True, 'stdout': '', 'stderr': ''}
    timeout = min(remaining, maximum) if maximum is not None else remaining
    try:
        result = subprocess.run(arguments, capture_output=True, timeout=timeout)
        return {'exitCode': result.returncode, 'timedOut': False,
                'stdout': result.stdout.decode('utf-8', errors='replace'),
                'stderr': result.stderr.decode('utf-8', errors='replace')}
    except subprocess.TimeoutExpired:
        return {'exitCode': None, 'timedOut': True, 'stdout': '', 'stderr': ''}
    except OSError as error:
        return {'exitCode': None, 'timedOut': False, 'stdout': '', 'stderr': '', 'errorType': type(error).__name__}


def status(result):
    return {key: result[key] for key in ('exitCode', 'timedOut', 'errorType') if key in result}


def screenshot(simulator, output, name, deadline):
    path = output / name
    result = command(['xcrun', 'simctl', 'io', simulator, 'screenshot', str(path)], deadline, maximum=10)
    valid = path.is_file() and path.read_bytes().startswith(b'\x89PNG\r\n\x1a\n')
    evidence = {**status(result), 'file': name, 'pngPresent': valid}
    if valid:
        data = path.read_bytes()
        evidence.update(bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
    return evidence


def write_json(output, name, evidence):
    temporary = output / (name + '.' + uuid.uuid4().hex + '.tmp')
    temporary.write_text(json.dumps(evidence, sort_keys=True, indent=2) + '\n')
    temporary.replace(output / name)


def appearance(simulator, deadline, mode=None, *, maximum=3):
    arguments = ['xcrun', 'simctl', 'ui', simulator, 'appearance']
    result = command(arguments + ([mode] if mode else []), deadline, maximum=maximum)
    value = result['stdout'].strip().lower() if mode is None else None
    return {**status(result), 'appearance': value if value in ('light', 'dark') else None}


def successful(result):
    return result['exitCode'] == 0 and not result['timedOut']


def read_session(simulator, output):
    session = json.loads((output / 'safari-prewarm.json').read_text())
    original = session.get('originalReadback', {})
    if (session.get('simulatorUDID') != simulator or session.get('originalAppearance') not in ('light', 'dark')
            or not re.fullmatch(r'[0-9a-f]{32}', session.get('nonce', ''))
            or original.get('exitCode') != 0 or original.get('timedOut') is not False
            or original.get('appearance') != session.get('originalAppearance')):
        raise ValueError('invalid appearance session')
    return session


def prewarm(simulator, output, *, defer_settings=False):
    # The host has at most one minute, including the native screen capture.
    # For UI-driven Settings, deduct the time used here from the full run.
    started = time.monotonic()
    deadline = started + 60
    evidence = {'schema': 1, 'bundleIdentifier': SETTINGS, 'budgetSeconds': 60,
                'simulatorUDID': simulator, 'nonce': uuid.uuid4().hex}
    try:
        installed = json.loads((output / 'safari-installation.json').read_text())
        if not isinstance(installed, dict) or installed.get('verified') is not True:
            raise ValueError()
    except (OSError, ValueError, TypeError):
        evidence.update(ready=False, reason='installation_not_verified')
        write_json(output, 'safari-prewarm.json', evidence)
        return 1
    original = appearance(simulator, deadline, maximum=8)
    evidence['originalReadback'] = original
    evidence['originalAppearance'] = original['appearance']
    # Persist the original before any mutation so always-cleanup can restore
    # it even if launch or the test process subsequently fails.
    write_json(output, 'safari-prewarm.json', evidence)
    if not successful(original) or original['appearance'] is None:
        evidence.update(ready=False, reason='original_appearance_unavailable')
        write_json(output, 'safari-prewarm.json', evidence)
        return 1
    if original['appearance'] == 'light':
        evidence['lightSet'] = {'skipped': True, 'reason': 'already_light'}
        evidence['lightReadback'] = original
    else:
        evidence['lightSet'] = appearance(simulator, deadline, 'light', maximum=8)
        evidence['lightReadback'] = appearance(simulator, deadline, maximum=8)
    if not successful(evidence['lightReadback']) or evidence['lightReadback']['appearance'] != 'light':
        evidence.update(ready=False, reason='light_appearance_not_verified')
        write_json(output, 'safari-prewarm.json', evidence)
        return 1
    if defer_settings:
        # Only the session is ready. XCTest must still enter the system
        # Settings UI, identify the installed extension and grant access.
        evidence.update(ready=True, readiness='verified_appearance_before_settings_ui',
                        reason='settings_deferred_to_ui', safariLaunchDeferred=True,
                        settingsLaunch={'bundleIdentifier': SETTINGS, 'deferred': True, 'ready': False})
        evidence['screenshot'] = screenshot(simulator, output, 'safari-prewarm.png', deadline)
        evidence['prewarmElapsedMs'] = math.ceil((time.monotonic() - started) * 1000)
        if evidence['prewarmElapsedMs'] >= 60_000:
            evidence.update(ready=False, reason='settings_budget_exhausted')
        write_json(output, 'safari-prewarm.json', evidence)
        return 0 if evidence['ready'] else 1
    # Keep Safari out of the background while Settings grants take >30s.
    # The active runner requests Safari's public CLI launch just in time.
    result = command(['xcrun', 'simctl', 'launch', simulator, SETTINGS], deadline, reserve=10)
    matches = re.findall(r'^com\.apple\.Preferences: ([1-9][0-9]{0,9})\s*$', result['stdout'], re.M)
    pid = int(matches[0]) if len(matches) == 1 and int(matches[0]) <= 2147483647 else None
    ready = successful(result) and pid is not None
    evidence['settingsLaunch'] = {**status(result), 'bundleIdentifier': SETTINGS,
                                  'processID': pid, 'ready': ready}
    evidence.update(ready=ready, reason='settings_launch_succeeded' if ready else 'settings_launch_not_verified',
                    safariLaunchDeferred=True, readiness='public_cli_settings_only')
    evidence['screenshot'] = screenshot(simulator, output, 'safari-prewarm.png', deadline)
    write_json(output, 'safari-prewarm.json', evidence)
    return 0 if ready else 1


def verified_config(simulator, output):
    session = read_session(simulator, output)
    light = session.get('lightReadback', {})
    if (session.get('schema') != 1 or session.get('ready') is not True
            or light.get('exitCode') != 0 or light.get('timedOut') is not False
            or light.get('appearance') != 'light'):
        raise ValueError('Safari prewarm did not verify Light mode')
    config = {'schema': 1, 'nonce': session['nonce'], 'simulatorUDID': simulator, 'appearance': 'light'}
    if session.get('readiness') == 'verified_appearance_before_settings_ui':
        installed = json.loads((output / 'safari-installation.json').read_text())
        if installed.get('verified') is not True:
            raise ValueError('The UI-driven Safari preview requires a verified installation')
        elapsed = session.get('prewarmElapsedMs')
        if type(elapsed) is not int or not 0 <= elapsed < 60_000:
            raise ValueError('Missing or exhausted Safari prewarm budget')
        config['prewarmElapsedMs'] = elapsed
    return config


def prepare_driver(simulator, output, source):
    """Pass only this verified Simulator session to a one-use XCTest configuration."""
    if source is None or source.name != 'DoompilePreview-ios.xctestrun' or source.is_symlink():
        raise ValueError('Expected the hydrated iOS preview driver')
    config = verified_config(simulator, output)
    data = plistlib.loads(source.read_bytes())
    targets = []

    def visit(value):
        if isinstance(value, dict):
            if 'TestBundlePath' in value:
                targets.append(value)
            for child in value.values():
                visit(child)
        elif isinstance(value, list):
            for child in value:
                visit(child)

    visit(data)
    if len(targets) != 1 or not targets[0]['TestBundlePath'].endswith('/PlugIns/DoompileUITests.xctest'):
        raise ValueError('Expected one Doompile UI test target')
    environment = targets[0].setdefault('TestingEnvironmentVariables', {})
    key = 'DOOMPILE_PREVIEW_SAFARI_SESSION'
    if key in environment:
        raise ValueError('The source driver must not contain a previous Safari session')
    environment[key] = json.dumps(config, separators=(',', ':'))
    # Preserve __TESTROOT__ relative paths and never change cached products.
    with source.with_name('SafariTest.xctestrun').open('xb') as driver:
        plistlib.dump(data, driver)
    return 0


def coordinate(simulator, output):
    """Launch Safari, then apply Dark through fixed actions in the live runner."""
    deadline = time.monotonic() + 710
    stopped = [False]
    def stop(_signal, _frame):
        stopped[0] = True
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    config = verified_config(simulator, output)
    base = {key: config[key] for key in ('schema', 'nonce', 'simulatorUDID')}
    documents = None
    discovery = {'lookups': 0, 'lookupTimeouts': 0, 'lookupFailures': 0,
                 'generations': 0, 'configPublications': 0,
                 'containerFound': False, 'configPresent': False, 'ignoredStaleRequests': 0,
                 'activeBinding': False}
    actions = {}
    processed = set()
    next_lookup = 0
    cold = 'prewarmElapsedMs' in config
    consecutive_timeouts = 0
    last_log = None
    def permissions_started():
        # A fresh XCTest line can shorten the next wait. It cannot bind the
        # runner or grant access. A missing or buffered log is fine.
        nonlocal last_log
        log = output / 'test.log'
        try:
            info = log.lstat()
            revision = (info.st_ino, info.st_size, info.st_mtime_ns)
            if not stat.S_ISREG(info.st_mode) or revision == last_log:
                return False
            last_log = revision
            if info.st_mtime_ns <= (output / 'safari-prewarm.json').stat().st_mtime_ns:
                return False
            # Recheck the bounded prefix on changes, including truncation.
            with log.open('rb') as stream:
                return re.search(rb"^Test Case '-\[DoompileUITests\.PreviewTests testSafariPermissionsPreview\]' started\.\r?\n",
                                 stream.read(16 * 1024), re.M) is not None
        except OSError:
            return False
    def receipt(status_value, **fields):
        write_json(output, 'safari-appearance-coordinator.json',
                   {**base, 'status': status_value, 'discovery': discovery, 'actions': actions, **fields})
    def publish_config():
        try:
            existing = json.loads((documents / (APPEARANCE_PREFIX + 'config.json')).read_text())
        except (OSError, ValueError):
            existing = None
        if existing != config:
            write_json(documents, APPEARANCE_PREFIX + 'config.json', config)
            # Compare the completed atomic write with the runner's UTC read.
            # Artifact extraction times do not describe the original handoff.
            published = int(time.time() * 1000)
            discovery.setdefault('firstPublishedAtMs', published)
            discovery['lastPublishedAtMs'] = published
            discovery['configPublications'] += 1
        discovery['configPresent'] = True
    def resolve():
        nonlocal documents, next_lookup, cold, consecutive_timeouts
        result = command(['xcrun', 'simctl', 'get_app_container', simulator, RUNNER, 'data'], deadline, maximum=3)
        discovery['lookups'] += 1
        discovery['lastCLIStatus'] = status(result)
        if result['timedOut']:
            discovery['lookupTimeouts'] += 1
        elif not successful(result):
            discovery['lookupFailures'] += 1
        consecutive_timeouts = consecutive_timeouts + 1 if result['timedOut'] else 0
        # Before the first container only, 4s idle + 3s CLI still fits the
        # runner's 8s config wait. Keep ordinary polling after discovery.
        next_lookup = time.monotonic() + (4 if cold and consecutive_timeouts >= 3 else 1)
        try:
            container = Path(result['stdout'].strip())
            if not successful(result) or not container.is_absolute() or not container.is_dir():
                raise OSError()
            candidate = container / 'Documents'
            candidate.mkdir(exist_ok=True)
            path_hash = hashlib.sha256(str(candidate).encode()).hexdigest()
            if discovery.get('documentsPathSHA256') != path_hash:
                discovery['generations'] += 1
            documents = candidate
            cold = False
            discovery['containerFound'] = True
            try:
                discovery['containerUUID'] = str(uuid.UUID(container.name))
            except ValueError:
                discovery['containerUUID'] = None
            discovery['documentsPathSHA256'] = path_hash
            publish_config()
        except (OSError, ValueError):
            documents = None
            discovery.update(containerFound=False, configPresent=False)
        receipt('waiting')
    while not stopped[0] and time.monotonic() < deadline:
        poll_started = time.monotonic()
        if cold and consecutive_timeouts >= 3 and permissions_started():
            cold = False
            next_lookup = 0
        if documents is not None and not discovery['activeBinding']:
            # The isolated runner can bind the verified prewarm session while
            # Settings is in use, without issuing any command. Stop repeated
            # simctl lookups only when this one-use session identifies itself.
            try:
                binding = json.loads((documents / (APPEARANCE_PREFIX + 'binding.json')).read_text())
                if binding == config:
                    discovery.update(activeBinding=True, boundBeforeLaunch=True)
                    receipt('waiting')
            except (OSError, ValueError):
                pass
        if discovery['activeBinding']:
            # A matching binding or verified request identifies the live
            # runner. Watch the files and rediscover a replaced container.
            if documents is None or not documents.is_dir():
                discovery['activeBinding'] = False
                documents = None
                next_lookup = 0
            else:
                try:
                    publish_config()
                except OSError:
                    discovery['activeBinding'] = False
                    documents = None
                    next_lookup = 0
        if not discovery['activeBinding'] and time.monotonic() >= next_lookup:
            resolve()
        if documents is None:
            time.sleep(0.25)
            continue
        try:
            request = json.loads((documents / (APPEARANCE_PREFIX + 'request.json')).read_text())
        except (OSError, ValueError):
            time.sleep(0.1)
            continue
        if isinstance(request, dict) and request.get('nonce') != base['nonce']:
            discovery['ignoredStaleRequests'] += 1
            time.sleep(0.1)
            continue
        request_id = request.get('requestID') if isinstance(request, dict) else None
        valid_id = isinstance(request_id, str) and re.fullmatch(
            r'[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}', request_id) is not None
        if valid_id and request_id in processed:
            time.sleep(0.1)
            continue
        action = request.get('action') if isinstance(request, dict) else None
        valid = (valid_id and request.get('schema') == 1 and request.get('nonce') == base['nonce']
                 and request.get('simulatorUDID') == simulator and action in ('launch_safari', 'dark'))
        ordered = action == 'launch_safari' and 'launch_safari' not in actions or action == 'dark' and actions.get('launch_safari', {}).get('status') == 'applied'
        ack = {**base, 'action': action if action in ('launch_safari', 'dark') else 'unsupported',
               'requestID': request_id if valid_id else None, 'status': 'rejected'}
        request_documents = documents
        if 'prewarmElapsedMs' in config:
            try:
                granted = json.loads((request_documents / (APPEARANCE_PREFIX + 'permissions.json')).read_text())
                valid = valid and granted == config
            except (OSError, ValueError):
                valid = False
        if valid and ordered and not stopped[0]:
            discovery['activeBinding'] = True
            if action == 'launch_safari':
                result = command(['xcrun', 'simctl', 'launch', simulator, SAFARI], deadline, maximum=25)
                matches = re.findall(r'^com\.apple\.mobilesafari: ([1-9][0-9]{0,9})\s*$', result['stdout'], re.M)
                pid = int(matches[0]) if len(matches) == 1 and int(matches[0]) <= 2147483647 else None
                ack['launch'] = {**status(result), 'bundleIdentifier': SAFARI, 'processID': pid}
                ack['status'] = 'applied' if successful(result) and pid is not None else 'failed'
            else:
                # The runner's 15 s ACK includes one poll, any required
                # container lookup, SET and a fresh CLI read. Charge actual
                # lookup and SET times, leaving a second for file exchange.
                started = time.monotonic()
                dark_deadline = min(deadline, poll_started + 14)
                ack['lookupElapsedMs'] = round((started - poll_started) * 1000)
                ack['set'] = appearance(simulator, dark_deadline, 'dark', maximum=8)
                ack['setElapsedMs'] = round((time.monotonic() - started) * 1000)
                ack['readback'] = appearance(simulator, dark_deadline, maximum=14)
                ack['elapsedMs'] = round((time.monotonic() - started) * 1000)
                ack['status'] = 'applied' if successful(ack['readback']) and ack['readback']['appearance'] == 'dark' else 'failed'
        # A disappearing bound directory needs a new public lookup/config. Do
        # not put an ACK into a detached, replaced runner container.
        if not request_documents.is_dir():
            discovery['activeBinding'] = False
            documents = None
            next_lookup = 0
            continue
        actions[ack['action']] = {key: value for key, value in ack.items() if key not in ('nonce', 'simulatorUDID', 'schema')}
        ack['discovery'] = discovery
        try:
            write_json(request_documents, APPEARANCE_PREFIX + 'ack.json', ack)
        except OSError:
            discovery['activeBinding'] = False
            documents = None
            next_lookup = 0
            continue
        receipt(ack['status'], action=ack['action'], requestID=ack['requestID'])
        if ack['status'] != 'applied' or action == 'dark':
            return 0 if ack['status'] == 'applied' else 1
        processed.add(request_id)
    receipt('stopped' if stopped[0] else 'timeout')
    return 0 if stopped[0] else 1


def check_cases(simulator, output, scenario):
    """Charge prewarm and both ordered tests, including their teardown, once."""
    config = verified_config(simulator, output)
    warm = config['prewarmElapsedMs']
    check = {'safari': 'testSafariSearchPreview', 'safari-recovery': 'testSafariSearchRecoveryPreview'}[scenario]
    coordinator = json.loads((output / 'safari-appearance-coordinator.json').read_text())
    if (any(coordinator.get(k) != config[k] for k in ('nonce', 'simulatorUDID', 'schema'))
            or coordinator.get('status') != 'applied'
            or any(coordinator.get('actions', {}).get(k, {}).get('status') != 'applied'
                   for k in ('launch_safari', 'dark'))):
        raise ValueError('Expected launch and Dark in the same Safari session')
    log = (output / 'test.log').read_text(errors='replace')
    cases = re.findall(r"^Test Case '-\[DoompileUITests\.PreviewTests (testSafari\w+)\]' (passed|failed|skipped) "
                       r"\((\d+)(?:\.(\d{1,3}))? seconds\)\.$", log, re.M)
    if [(name, status) for name, status, _, _ in cases] != [
            ('testSafariPermissionsPreview', 'passed'), (check, 'passed')]:
        raise ValueError('Expected both Safari stages once in the same invocation')
    settings, probe = [int(s) * 1000 + int(ms.ljust(3, '0')) for _, _, s, ms in cases]
    # verified_config caps prewarm at one minute. Settings may need some
    # of the interaction time, but the original four minutes never grow.
    total = warm + settings + probe
    if not 0 < settings <= 180_000 or not 0 < probe <= 180_000 or total > 240_000:
        raise ValueError(f'Safari exceeded its budget: {warm} + {settings} + {probe} = {total} ms')
    print(f'Verified Safari prewarm {warm} ms, Settings {settings} ms, interaction {probe} ms, total {total} ms')
    return 0


def restore(simulator, output):
    deadline = time.monotonic() + 30
    try:
        session = read_session(simulator, output)
    except (OSError, ValueError, TypeError, AttributeError):
        # No original readback means setup never changed global appearance.
        write_json(output, 'safari-appearance-restore.json', {'schema': 1, 'status': 'no_original_appearance'})
        return 0
    try:
        previous = json.loads((output / 'safari-appearance-restore.json').read_text())
        if previous.get('nonce') == session['nonce'] and previous.get('status') == 'restored':
            return 0
    except (OSError, ValueError, AttributeError):
        pass
    evidence = {'schema': 1, 'nonce': session['nonce'], 'simulatorUDID': simulator,
                'originalAppearance': session['originalAppearance']}
    evidence['initialReadback'] = appearance(simulator, deadline, maximum=8)
    if successful(evidence['initialReadback']) and evidence['initialReadback']['appearance'] == session['originalAppearance']:
        evidence.update(status='restored', action='already_original', readback=evidence['initialReadback'])
        write_json(output, 'safari-appearance-restore.json', evidence)
        return 0
    evidence['set'] = appearance(simulator, deadline, session['originalAppearance'], maximum=8)
    evidence['readback'] = appearance(simulator, deadline, maximum=8)
    # A CLI setter may time out after applying its change. Successful actual
    # readback proves restoration; keep setter status as diagnostic evidence.
    restored = successful(evidence['readback']) and evidence['readback']['appearance'] == session['originalAppearance']
    evidence['action'] = 'restore_original'
    evidence['status'] = 'restored' if restored else 'failed'
    write_json(output, 'safari-appearance-restore.json', evidence)
    return 0 if restored else 1


def redacted_log(value):
    value = re.sub(r'\b[A-Za-z][A-Za-z0-9+.-]*:[^\s<>"\']+', '<url>', value)
    value = re.sub(r'\bBearer\s+[^\s,;]+', 'Bearer <redacted>', value, flags=re.I)
    return re.sub(r'\b(authorization|cookie|set-cookie|access_token|refresh_token|id_token)["\']?\s*[:=].*',
                  r'\1=<redacted sensitive payload>', value, flags=re.I)


def failure_evidence(simulator, output):
    deadline = time.monotonic() + 45
    evidence = {'schema': 1, 'bundleIdentifier': SAFARI, 'budgetSeconds': 45}
    evidence['screenshot'] = screenshot(simulator, output, 'safari-failure.png', deadline)
    result = command(['xcrun', 'simctl', 'spawn', simulator, 'log', 'show', '--last', '15m',
                      '--style', 'compact', '--predicate', LAUNCH_PREDICATE], deadline, maximum=30)
    content = redacted_log(result['stdout'] + result['stderr']).encode('utf-8')
    clipped = content[-LOG_LIMIT:]
    # A byte cap also applies to long/non-ASCII native log messages.
    (output / 'safari-launch.log').write_bytes(clipped)
    evidence['log'] = {**status(result), 'file': 'safari-launch.log', 'lastMinutes': 15,
                       'maximumBytes': LOG_LIMIT, 'bytes': len(clipped),
                       'truncated': len(content) > LOG_LIMIT, 'urlsRedacted': True,
                       'sha256': hashlib.sha256(clipped).hexdigest()}
    write_json(output, 'safari-failure.json', evidence)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('prewarm', 'driver', 'coordinate', 'check', 'restore', 'failure'))
    parser.add_argument('--simulator', required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--source', type=Path)
    parser.add_argument('--scenario', choices=('safari', 'safari-recovery'))
    parser.add_argument('--defer-settings', action='store_true',
                        help='Verify the session now and open system Settings once through the UI test')
    args = parser.parse_args()
    if args.defer_settings and args.mode != 'prewarm':
        parser.error('--defer-settings applies only to prewarm')
    args.output.mkdir(parents=True, exist_ok=True)
    if args.mode == 'check':
        if not args.scenario:
            parser.error('check requires --scenario')
        return check_cases(args.simulator, args.output, args.scenario)
    if args.mode == 'driver':
        return prepare_driver(args.simulator, args.output, args.source)
    if args.mode == 'prewarm':
        return prewarm(args.simulator, args.output, defer_settings=args.defer_settings)
    return {'coordinate': coordinate, 'restore': restore, 'failure': failure_evidence}[args.mode](args.simulator, args.output)


if __name__ == '__main__':
    raise SystemExit(main())
