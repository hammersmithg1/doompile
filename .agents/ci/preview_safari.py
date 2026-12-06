#!/usr/bin/env python3
"""Bounded public Simulator setup and independent evidence for Safari previews."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import time

SAFARI = 'com.apple.mobilesafari'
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
    (output / name).write_text(json.dumps(evidence, sort_keys=True, indent=2) + '\n')


def prewarm(simulator, output):
    # The entire public launch + native screen capture fits the existing 60s
    # setup budget. Leave the final ten seconds for independent screen evidence.
    deadline = time.monotonic() + 60
    evidence = {'schema': 1, 'bundleIdentifier': SAFARI, 'budgetSeconds': 60}
    try:
        installed = json.loads((output / 'safari-installation.json').read_text())
        if not isinstance(installed, dict) or installed.get('verified') is not True:
            raise ValueError()
    except (OSError, ValueError, TypeError):
        evidence.update(ready=False, reason='installation_not_verified')
        write_json(output, 'safari-prewarm.json', evidence)
        return 1
    result = command(['xcrun', 'simctl', 'launch', simulator, SAFARI], deadline, reserve=10)
    matches = re.findall(r'^com\.apple\.mobilesafari: ([1-9][0-9]{0,9})\s*$', result['stdout'], re.M)
    pid = int(matches[0]) if len(matches) == 1 and int(matches[0]) <= 2147483647 else None
    launched = result['exitCode'] == 0 and not result['timedOut'] and pid is not None
    reason = ('launch_succeeded' if launched else 'launch_timeout' if result['timedOut']
              else 'pid_not_reported' if result['exitCode'] == 0 else 'launch_failed')
    evidence.update(launch=status(result), ready=launched, reason=reason,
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
    return 0 if launched else 1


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
    parser.add_argument('mode', choices=('prewarm', 'failure'))
    parser.add_argument('--simulator', required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    return prewarm(args.simulator, args.output) if args.mode == 'prewarm' else failure_evidence(args.simulator, args.output)


if __name__ == '__main__':
    raise SystemExit(main())
