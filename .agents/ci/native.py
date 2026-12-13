#!/usr/bin/env python3
"""Native release entry point; invoke through the canonical setec wrapper."""
import importlib.util
import hashlib
import json
from datetime import datetime, timezone
import os
import re
import socket
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
NAMES = ['APPLE_TEAM_ID','APP_STORE_CONNECT_KEY_ID','APP_STORE_CONNECT_ISSUER_ID',
 'APP_STORE_CONNECT_P8_BASE64','IOS_DISTRIBUTION_P12_BASE64','IOS_DISTRIBUTION_P12_PASSWORD',
 'IOS_PROFILE_APP_BASE64','IOS_PROFILE_WATCH_APP_BASE64','IOS_PROFILE_WATCH_WIDGET_BASE64','IOS_PROFILE_SAFARI_BASE64','IOS_PROFILE_SHARE_BASE64','MACOS_DEVELOPER_ID_P12_BASE64','MACOS_DEVELOPER_ID_P12_PASSWORD',
 'DOOMPILE_MACOS_UPDATE_PRIVATE_KEY']

def restore_ci_dns():
    # Load setec inputs first, then retain runner DNS for public requests.
    if os.environ.get('GITHUB_ACTIONS') != 'true':
        return
    subprocess.run(['sudo','tailscale','set','--accept-dns=false'],check=True)
    if os.environ.get('RUNNER_OS') == 'macOS':
        # github-action@v4 configures Ethernet outside the daemon; match its reset.
        for setting in ('-setdnsservers','-setsearchdomains'):
            subprocess.run(['networksetup',setting,'Ethernet','Empty'],check=True)
    deadline = time.monotonic()+30
    while True:
        try:
            for host in ('github.com', 'api.appstoreconnect.apple.com'):
                socket.getaddrinfo(host,443,type=socket.SOCK_STREAM)
            print('Public runner DNS is available; Tailscale remains connected',flush=True)
            return
        except socket.gaierror:
            if time.monotonic()>=deadline:
                raise SystemExit('Public runner DNS did not recover after leaving tailnet DNS')
            time.sleep(2)


def main():
    if os.environ.get('GITHUB_ACTIONS') == 'true':
        if os.environ.get('GITHUB_REF') != 'refs/heads/main':
            raise SystemExit('Release signing is limited to main')
        for name in NAMES:
            value = os.environ.get(name)
            if value:
                escaped = value.replace('%','%25').replace('\r','%0D').replace('\n','%0A')
                print('::add-mask::'+escaped, flush=True)
    restore_ci_dns()
    environment = os.environ.copy()
    kind = sys.argv[1]
    if kind == 'ios':
        spec = importlib.util.spec_from_file_location('apple_api', ROOT/'.agents/ci/apple_api.py')
        api = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(api)
        number = api.next_build()
        environment['DOOMPILE_IOS_BUILD_NUMBER'] = number
        environment['IOS_SIGNING_MODE'] = environment.get('IOS_SIGNING_MODE') or 'manual'
        print('Uploading iOS build '+number, flush=True)
        command = ['bash', 'apps/ios/scripts/testflight.sh']
    elif kind in ('macos-personal','macos-notarized'):
        number = environment.get('DOOMPILE_MACOS_BUILD_NUMBER','').strip()
        if not number:
            series = environment.get('DOOMPILE_MACOS_BUILD_SERIES', '')
            run = environment.get('GITHUB_RUN_ID', '')
            attempt = environment.get('GITHUB_RUN_ATTEMPT', '')
            if not all(part.isdecimal() and int(part) > 0 for part in (series, run, attempt)):
                raise SystemExit('Set DOOMPILE_MACOS_BUILD_SERIES for CI or an explicit Mac build number.')
            # The configured series starts above the previous release channel.
            # Run IDs distinguish automatic and manually dispatched builds.
            number = f'{series}.{run}.{attempt}'
        environment['DOOMPILE_MACOS_BUILD_NUMBER'] = number
        print('Packaging Mac build '+number, flush=True)
        command = ['bash', 'apps/macos/scripts/'+('personal-release.sh' if kind == 'macos-personal' else 'release.sh')]
    else:
        raise SystemExit('Expected ios, macos-personal or macos-notarized')
    subprocess.run(command, cwd=ROOT, env=environment, check=True)
    if kind == 'ios':
        release = ROOT/'apps/ios/build/release'
        manifest_bytes = (release/'release.json').read_bytes()
        manifest = json.loads(manifest_bytes)
        receipt = json.loads((release/'TestFlight-upload.json').read_text())
        upload_uuid = validated_upload_uuid(receipt, manifest_bytes, number, environment.get('GITHUB_SHA'))
        availability = wait_for_testflight(api, number, upload_uuid, manifest['version'])
        availability.update(commit=environment.get('GITHUB_SHA', ''), platform='ios', schema=1)
        output = ROOT/'apps/ios/build/release/TestFlight-availability.json'
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(availability, indent=2)+'\n')
        print('Confirmed TestFlight availability receipt: '+str(output.relative_to(ROOT)), flush=True)


def validated_upload_uuid(receipt, manifest_bytes, number, commit=None):
    manifest = json.loads(manifest_bytes)
    identifier = receipt.get('deliveryUUID') if isinstance(receipt, dict) else None
    if (not isinstance(identifier, str) or not re.fullmatch(
            r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', identifier)
            or identifier.replace('-', '') == '0' * 32
            or type(receipt.get('schema')) is not int or receipt['schema'] != 1 or receipt.get('platform') != 'ios'
            or not isinstance(manifest, dict)
            or manifest.get('platform') != 'ios' or manifest.get('build') != number
            or not isinstance(manifest.get('version'), str) or not manifest['version']
            or not re.fullmatch(r'[0-9a-f]{40}', manifest.get('commit', ''))
            or commit is not None and manifest['commit'] != commit
            or receipt.get('buildNumber') != number or receipt.get('version') != manifest['version']
            or receipt.get('commit') != manifest['commit']
            or receipt.get('manifestSHA256') != hashlib.sha256(manifest_bytes).hexdigest()):
        raise SystemExit('The exact iOS upload receipt is missing, stale or invalid')
    return identifier


def upload_progress(api, identifier, number, version):
    try:
        response = api.request('/v1/buildUploads/'+identifier+'?include=build')
    except RuntimeError as error:
        # The known upload can briefly be absent before Apple's ingestion API
        # exposes it. Do not hide authentication, network or other API errors.
        if str(error).startswith('App Store Connect HTTP 404 '):
            return None
        raise
    resource = response.get('data') if isinstance(response, dict) else None
    if not isinstance(resource, dict) or not isinstance(resource.get('attributes'), dict):
        raise SystemExit('App Store Connect returned a malformed upload')
    attributes = resource['attributes']
    state = attributes.get('state', {})
    if (resource.get('type') != 'buildUploads' or resource.get('id') != identifier
            or attributes.get('cfBundleVersion') != number
            or attributes.get('cfBundleShortVersionString') != version or attributes.get('platform') != 'IOS'
            or not isinstance(state, dict) or not isinstance(state.get('state'), str)
            or not re.fullmatch(r'[A-Z_]{1,64}', state['state'])):
        raise SystemExit('App Store Connect returned a different or malformed upload')
    print('App Store Connect upload '+number+': '+state['state'], flush=True)
    if state['state'] == 'FAILED':
        # Apple descriptions can include paths or other private metadata. Keep
        # the actionable validation codes without printing the raw response.
        errors = state.get('errors', [])
        codes = [str(item.get('code', '')) for item in errors if isinstance(item, dict)] if isinstance(errors, list) else []
        codes = [code for code in codes if re.fullmatch(r'[0-9]{1,10}', code)][:16]
        raise SystemExit('Apple rejected upload for iOS build '+number+'; codes: '+(','.join(codes) or 'withheld'))
    if state['state'] != 'COMPLETE':
        return None
    build = resource.get('relationships', {}).get('build', {}).get('data')
    if build is None:
        return None
    if (not isinstance(build, dict) or build.get('type') != 'builds'
            or not isinstance(build.get('id'), str) or not re.fullmatch(r'[A-Za-z0-9-]{1,100}', build['id'])):
        raise SystemExit('App Store Connect returned a malformed upload build relationship')
    return build['id']


def wait_for_testflight(api, number, upload_uuid, version, *, timeout=1200, poll_interval=20, now=time.monotonic, sleep=time.sleep):
    """Return evidence only when the exact uploaded build is available to testers."""
    deadline = now()+timeout
    while now()<deadline:
        api.access_token.cache_clear()
        build_id = upload_progress(api, upload_uuid, number, version)
        if build_id is None:
            sleep(poll_interval)
            continue
        found = next((b for b in api.builds().get('data',[]) if b['id'] == build_id and b['attributes']['version']==number), None)
        state = found['attributes']['processingState'] if found else 'WAITING_FOR_APPLE'
        print('App Store Connect '+number+': '+state, flush=True)
        if state == 'VALID':
            detail = api.request('/v1/builds/'+found['id']+'/buildBetaDetail')
            beta_state = detail['data']['attributes']['internalBuildState']
            print('TestFlight '+number+': '+beta_state, flush=True)
            if beta_state == 'IN_BETA_TESTING':
                return {
                    'buildNumber': number, 'buildId': found['id'],
                    'deliveryUUID': upload_uuid,
                    'processingState': state, 'internalBuildState': beta_state,
                    'verifiedAt': datetime.now(timezone.utc).isoformat(),
                }
            if beta_state in ('MISSING_EXPORT_COMPLIANCE', 'PROCESSING_EXCEPTION', 'EXPIRED'):
                raise SystemExit('TestFlight cannot distribute build '+number+': '+beta_state)
        if state in ('FAILED','INVALID'):
            raise SystemExit('Apple rejected build '+number)
        sleep(poll_interval)
    raise SystemExit('Timed out waiting for the build to be processed and available in TestFlight')

if __name__ == '__main__':
    main()
