#!/usr/bin/env python3
"""Prepare local Developer ID export before spending time building the archive."""
import argparse
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
from urllib.parse import urlencode, urlsplit

ROOT = Path(__file__).resolve().parents[3]


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


signing = module('mac_safari_signing', Path(__file__).with_name('verify-safari-signing.py'))
api = module('mac_signing_apple_api', ROOT / '.agents/ci/apple_api.py')


def run(args, *, data=None, env=None):
    result = subprocess.run(args, input=data, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if result.returncode:
        detail = result.stderr.decode(errors='replace').strip()[:2000]
        raise ValueError('Signing preparation command failed: ' + args[0]
                         + ('\n' + detail if detail else ''))
    return result.stdout


def choose_profile(candidates, bundle, team, certificate, domains=()):
    suitable = []
    for record, profile, content in candidates:
        attributes = record.get('attributes', {})
        if attributes.get('profileType') != 'MAC_APP_DIRECT' or attributes.get('profileState') != 'ACTIVE':
            continue
        try:
            signing.validate_profile(profile, bundle, team, domains)
            signing.require(certificate in profile.get('DeveloperCertificates', []), 'Profile belongs to another certificate')
            signing.require(re.fullmatch(r'[0-9A-Fa-f-]{36}', profile.get('UUID', '')) is not None, 'Invalid profile UUID')
        except ValueError:
            continue
        suitable.append((record, profile, content))
    signing.require(bool(suitable), 'No valid local Developer ID profile for ' + bundle + ' with the required certificate and entitlements')
    return max(suitable, key=lambda item: item[1]['ExpirationDate'])


def api_rows(path):
    endpoint = path.split('?', 1)[0]
    seen = set()
    rows = []
    while path:
        signing.require(path not in seen, 'Apple repeated a profile page')
        seen.add(path)
        page = api.request(path)
        rows.extend(page['data'])
        next_url = page.get('links', {}).get('next')
        path = None
        if next_url:
            parsed = urlsplit(next_url)
            signing.require(parsed.scheme == 'https' and parsed.netloc == 'api.appstoreconnect.apple.com' and parsed.path == endpoint,
                            'Unexpected Apple profile pagination URL')
            path = parsed.path + ('?' + parsed.query if parsed.query else '')
    return rows


def profiles_directory():
    return Path.home() / 'Library/Developer/Xcode/UserData/Provisioning Profiles'


def cleanup(directory):
    ledger = directory / 'installed-profiles.json'
    if not ledger.is_file():
        return
    for value in json.loads(ledger.read_text()):
        path = Path(value)
        signing.require(path.parent == profiles_directory() and re.fullmatch(r'[0-9A-Fa-f-]{36}\.provisionprofile', path.name),
                        'Refusing to remove an unrelated provisioning profile')
        path.unlink(missing_ok=True)
    ledger.unlink()


def save_ledger(directory, installed):
    temporary = directory / 'installed-profiles.json.tmp'
    temporary.write_text(json.dumps(installed))
    temporary.replace(directory / 'installed-profiles.json')


def prepare(directory, keychain):
    team = os.environ['APPLE_TEAM_ID']
    env = {**os.environ, 'MACOS_DEVELOPER_ID_P12_PASSWORD': os.environ.get('MACOS_DEVELOPER_ID_P12_PASSWORD', '')}
    pem = run(['openssl', 'pkcs12', '-in', str(directory / 'DeveloperID.p12'), '-nokeys', '-clcerts',
               '-passin', 'env:MACOS_DEVELOPER_ID_P12_PASSWORD'], env=env)
    signing.require(pem.count(b'-----BEGIN CERTIFICATE-----') == 1, 'Expected one Developer ID leaf certificate')
    pem = pem[pem.index(b'-----BEGIN CERTIFICATE-----'):]
    certificate = run(['openssl', 'x509', '-outform', 'DER'], data=pem)
    fingerprint = hashlib.sha1(certificate).hexdigest().upper()
    identities = run(['security', 'find-identity', '-v', '-p', 'codesigning', str(keychain)]).decode()
    signing.require(re.search(r'\b' + fingerprint + r'\s+"Developer ID Application:[^\n]*\(' + re.escape(team) + r'\)"', identities),
                    'The imported Developer ID certificate has no valid local signing identity for this team')
    # Exercise signing and the certificate extraction used after export before
    # spending time on an archive. This is a throwaway executable, never shipped.
    probe = directory / 'SigningProbe'
    shutil.copyfile('/usr/bin/true', probe)
    probe.chmod(0o700)
    run(['codesign', '--force', '--sign', fingerprint, '--timestamp=none',
         '--keychain', str(keychain), str(probe)])
    signing.require(signing.extract_leaf_certificate(probe) == certificate,
                    'The local signing probe used a different certificate')
    host = plistlib.loads((ROOT / 'apps/macos/Doompile/App.entitlements').read_bytes())
    domains = host.get('com.apple.developer.associated-domains', [])
    selected = {}
    installed = []
    for bundle in ('app.doompile.macos', 'app.doompile.macos.safari'):
        rows = api_rows('/v1/bundleIds?' + urlencode({'filter[identifier]': bundle}))
        rows = [row for row in rows if row.get('attributes', {}).get('identifier') == bundle]
        signing.require(len(rows) == 1, 'Expected one registered identifier for ' + bundle)
        records = api_rows('/v1/bundleIds/' + rows[0]['id'] + '/profiles?limit=200')
        candidates = []
        for record in records:
            content = base64.b64decode(record['attributes']['profileContent'], validate=True)
            profile = plistlib.loads(run(['security', 'cms', '-D'], data=content))
            candidates.append((record, profile, content))
        _, profile, content = choose_profile(candidates, bundle, team, certificate, domains if bundle == 'app.doompile.macos' else ())
        destination = profiles_directory() / (profile['UUID'] + '.provisionprofile')
        destination.parent.mkdir(parents=True, exist_ok=True)
        if destination.exists():
            signing.require(destination.read_bytes() == content, 'Refusing to replace an existing provisioning profile')
        else:
            installed.append(str(destination))
            save_ledger(directory, installed)
            try:
                with destination.open('xb') as output:
                    output.write(content)
                destination.chmod(0o600)
            except FileExistsError:
                installed.remove(str(destination))
                save_ledger(directory, installed)
                raise ValueError('A provisioning profile appeared during installation') from None
        selected[bundle] = profile['UUID']
    options = {'method': 'developer-id', 'destination': 'export', 'teamID': team, 'signingStyle': 'manual',
               'manageAppVersionAndBuildNumber': False,
               'signingCertificate': fingerprint, 'provisioningProfiles': selected}
    (directory / 'ExportOptions.plist').write_bytes(plistlib.dumps(options))
    print('Verified local Developer ID identity and both matching profiles; manual export is ready.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--keychain', type=Path)
    parser.add_argument('--cleanup', action='store_true')
    args = parser.parse_args()
    try:
        if args.cleanup:
            cleanup(args.directory)
        else:
            signing.require(args.keychain is not None, 'A local signing keychain is required')
            prepare(args.directory, args.keychain)
    except (ValueError, KeyError, OSError, RuntimeError, plistlib.InvalidFileException) as error:
        raise SystemExit('Mac signing preparation failed: ' + str(error)) from None
