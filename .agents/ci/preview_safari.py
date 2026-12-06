#!/usr/bin/env python3
"""Bounded public Simulator setup and independent evidence for Safari previews."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import signal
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


def appearance(simulator, deadline, mode=None):
    arguments = ['xcrun', 'simctl', 'ui', simulator, 'appearance']
    result = command(arguments + ([mode] if mode else []), deadline, maximum=3)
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


def prewarm(simulator, output):
    # The entire public launch + native screen capture fits the existing 60s
    # setup budget. Leave the final ten seconds for independent screen evidence.
    deadline = time.monotonic() + 60
    evidence = {'schema': 1, 'bundleIdentifier': SAFARI, 'budgetSeconds': 60,
                'simulatorUDID': simulator, 'nonce': uuid.uuid4().hex}
    try:
        installed = json.loads((output / 'safari-installation.json').read_text())
        if not isinstance(installed, dict) or installed.get('verified') is not True:
            raise ValueError()
    except (OSError, ValueError, TypeError):
        evidence.update(ready=False, reason='installation_not_verified')
        write_json(output, 'safari-prewarm.json', evidence)
        return 1
    original = appearance(simulator, deadline)
    evidence['originalReadback'] = original
    evidence['originalAppearance'] = original['appearance']
    # Persist the original before any mutation so always-cleanup can restore
    # it even if launch or the test process subsequently fails.
    write_json(output, 'safari-prewarm.json', evidence)
    if not successful(original) or original['appearance'] is None:
        evidence.update(ready=False, reason='original_appearance_unavailable')
        write_json(output, 'safari-prewarm.json', evidence)
        return 1
    evidence['lightSet'] = appearance(simulator, deadline, 'light')
    evidence['lightReadback'] = appearance(simulator, deadline)
    if not successful(evidence['lightSet']) or not successful(evidence['lightReadback']) or evidence['lightReadback']['appearance'] != 'light':
        evidence.update(ready=False, reason='light_appearance_not_verified')
        write_json(output, 'safari-prewarm.json', evidence)
        return 1
    # Warm both system apps inside the same setup deadline. Reserve time for
    # Safari and the screen capture; XCTest must not cold-restart Settings.
    settings = command(['xcrun', 'simctl', 'launch', simulator, SETTINGS], deadline, reserve=30)
    matches = re.findall(r'^com\.apple\.Preferences: ([1-9][0-9]{0,9})\s*$', settings['stdout'], re.M)
    settings_pid = int(matches[0]) if len(matches) == 1 and int(matches[0]) <= 2147483647 else None
    settings_ready = successful(settings) and settings_pid is not None
    evidence['settingsLaunch'] = {**status(settings), 'bundleIdentifier': SETTINGS,
                                  'processID': settings_pid, 'ready': settings_ready}
    result = command(['xcrun', 'simctl', 'launch', simulator, SAFARI], deadline, reserve=10)
    matches = re.findall(r'^com\.apple\.mobilesafari: ([1-9][0-9]{0,9})\s*$', result['stdout'], re.M)
    pid = int(matches[0]) if len(matches) == 1 and int(matches[0]) <= 2147483647 else None
    launched = result['exitCode'] == 0 and not result['timedOut'] and pid is not None
    reason = ('launch_succeeded' if launched else 'launch_timeout' if result['timedOut']
              else 'pid_not_reported' if result['exitCode'] == 0 else 'launch_failed')
    ready = settings_ready and launched
    evidence.update(launch=status(result), ready=ready, reason=reason if settings_ready else 'settings_launch_not_verified',
                    processID=pid, readiness='public_cli_process_only')
    # Preserve only structured public CLI failure metadata, never raw stderr,
    # URLs, environment variables, page contents, or authentication values.
    domain = re.search(r'\b[Dd]omain[=:]\s*([A-Za-z0-9_.-]{1,128})(?=[,\s)])', result['stderr'])
    code = re.search(r'\b[Cc]ode[=:]\s*(-?[0-9]{1,10})(?=[,\s)])', result['stderr'])
    if domain is not None:
        evidence['errorDomain'] = domain[1]
    if code is not None:
        evidence['errorCode'] = int(code[1])
    evidence['screenshot'] = screenshot(simulator, output, 'safari-prewarm.png', deadline)
    write_json(output, 'safari-prewarm.json', evidence)
    return 0 if ready else 1


def coordinate(simulator, output):
    """One fixed Dark request in this runner's Documents; never execute input."""
    deadline = time.monotonic() + 710
    stopped = [False]
    def stop(_signal, _frame):
        stopped[0] = True
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    session = read_session(simulator, output)
    if session.get('ready') is not True or session.get('lightReadback', {}).get('appearance') != 'light':
        return 1
    base = {'schema': 1, 'nonce': session['nonce'], 'simulatorUDID': simulator}
    documents = None
    discovery = {'lookups': 0, 'generations': 0, 'configPublications': 0,
                 'containerFound': False, 'configPresent': False, 'ignoredStaleRequests': 0}
    config = {**base, 'appearance': 'light'}
    next_lookup = 0
    def resolve():
        nonlocal documents, next_lookup
        result = command(['xcrun', 'simctl', 'get_app_container', simulator, RUNNER, 'data'], deadline, maximum=3)
        discovery['lookups'] += 1
        discovery['lastCLIStatus'] = status(result)
        next_lookup = time.monotonic() + 1
        try:
            container = Path(result['stdout'].strip())
            if not successful(result) or not container.is_absolute() or not container.is_dir():
                raise OSError()
            candidate = container / 'Documents'
            candidate.mkdir(exist_ok=True)
            path_hash = hashlib.sha256(str(candidate).encode()).hexdigest()
            changed = discovery.get('documentsPathSHA256') != path_hash
            if changed:
                discovery['generations'] += 1
            documents = candidate
            discovery['containerFound'] = True
            try:
                discovery['containerUUID'] = str(uuid.UUID(container.name))
            except ValueError:
                discovery['containerUUID'] = None
            discovery['documentsPathSHA256'] = path_hash
            try:
                existing = json.loads((documents / (APPEARANCE_PREFIX + 'config.json')).read_text())
            except (OSError, ValueError):
                existing = None
            if changed or existing != config:
                # Reinstallation can replace the runner's data container. Do
                # not delete a fresh request while repairing its config file.
                write_json(documents, APPEARANCE_PREFIX + 'config.json', config)
                discovery['configPublications'] += 1
            discovery['configPresent'] = True
        except (OSError, ValueError):
            documents = None
            discovery.update(containerFound=False, configPresent=False)
        write_json(output, 'safari-appearance-coordinator.json', {**base, 'status': 'waiting', 'discovery': discovery})
        return documents
    while not stopped[0] and time.monotonic() < deadline:
        resolved_this_iteration = False
        if time.monotonic() >= next_lookup:
            resolve()
            resolved_this_iteration = True
        if documents is None:
            time.sleep(0.25)
            continue
        request_documents = documents
        try:
            request = json.loads((documents / (APPEARANCE_PREFIX + 'request.json')).read_text())
        except (OSError, ValueError):
            time.sleep(0.1)
            continue
        # An old run's request is not a request from this runner session. Wait
        # for the fresh nonce instead of rejecting it before XCTest can write.
        if isinstance(request, dict) and request.get('nonce') != base['nonce']:
            discovery['ignoredStaleRequests'] += 1
            time.sleep(0.1)
            continue
        request_id = request.get('requestID') if isinstance(request, dict) else None
        valid_id = isinstance(request_id, str) and re.fullmatch(
            r'[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}', request_id) is not None
        valid = (valid_id and request.get('schema') == 1 and request.get('nonce') == base['nonce']
                 and request.get('simulatorUDID') == simulator and request.get('action') == 'dark')
        ack = {**base, 'action': 'dark', 'requestID': request_id if valid_id else None, 'status': 'rejected'}
        # Bind the action and ACK to the publicly resolved current container,
        # including after a bounded CLI call that may span a reinstall.
        # Reuse a lookup completed in this iteration. With the post-action
        # lookup this leaves at most four 3s CLI calls inside the 15s ACK wait.
        if not resolved_this_iteration and resolve() != request_documents:
            continue
        if valid and not stopped[0]:
            ack['set'] = appearance(simulator, deadline, 'dark')
            ack['readback'] = appearance(simulator, deadline)
            if successful(ack['readback']) and ack['readback']['appearance'] == 'dark':
                ack['status'] = 'applied'
            else:
                ack['status'] = 'failed'
        if resolve() != request_documents:
            continue
        ack['discovery'] = discovery
        try:
            write_json(request_documents, APPEARANCE_PREFIX + 'ack.json', ack)
        except OSError:
            documents = None
            continue
        write_json(output, 'safari-appearance-coordinator.json', ack)
        return 0 if ack['status'] == 'applied' else 1
    write_json(output, 'safari-appearance-coordinator.json', {**base, 'status': 'stopped' if stopped[0] else 'timeout',
                                                            'discovery': discovery})
    return 0 if stopped[0] else 1


def restore(simulator, output):
    deadline = time.monotonic() + 10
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
    evidence['initialReadback'] = appearance(simulator, deadline)
    if successful(evidence['initialReadback']) and evidence['initialReadback']['appearance'] == session['originalAppearance']:
        evidence.update(status='restored', action='already_original', readback=evidence['initialReadback'])
        write_json(output, 'safari-appearance-restore.json', evidence)
        return 0
    evidence['set'] = appearance(simulator, deadline, session['originalAppearance'])
    evidence['readback'] = appearance(simulator, deadline)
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
    parser.add_argument('mode', choices=('prewarm', 'coordinate', 'restore', 'failure'))
    parser.add_argument('--simulator', required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    return {'prewarm': prewarm, 'coordinate': coordinate, 'restore': restore, 'failure': failure_evidence}[args.mode](args.simulator, args.output)


if __name__ == '__main__':
    raise SystemExit(main())
