#!/usr/bin/env python3
"""Verify the exported Developer ID app before publication."""
import argparse
from datetime import datetime, timezone
import hashlib
from pathlib import Path
import plistlib
import re
import subprocess
import tempfile


def require(condition, message):
    if not condition:
        raise ValueError(message)


def validate_profile(profile, bundle, team, associated_domains=()):
    require(team in profile.get('TeamIdentifier', []), 'Provisioning profile belongs to another team')
    require(profile.get('ProvisionsAllDevices') is True, 'A Developer ID provisioning profile is required')
    expires = profile.get('ExpirationDate')
    require(isinstance(expires, datetime) and expires.replace(tzinfo=timezone.utc) > datetime.now(timezone.utc),
            'Provisioning profile is expired or has no expiration')
    entitlements = profile.get('Entitlements', {})
    identifier = entitlements.get('com.apple.application-identifier', entitlements.get('application-identifier', ''))
    require(any(identifier == prefix + '.' + bundle for prefix in profile.get('ApplicationIdentifierPrefix', [])),
            'Provisioning profile does not match the bundle and App ID prefix')
    require(entitlements.get('com.apple.developer.team-identifier') == team,
            'Provisioning profile entitlement belongs to another team')
    require(not entitlements.get('get-task-allow') and not entitlements.get('com.apple.security.get-task-allow'),
            'A distribution profile must not allow debugging')
    domains = entitlements.get('com.apple.developer.associated-domains', [])
    if isinstance(domains, str):
        domains = [domains]
    require(not associated_domains or '*' in domains or all(domain in domains for domain in associated_domains),
            'Provisioning profile does not authorize the associated domains')


def validate_export_selection(certificate, profile, bundle, options):
    require(hashlib.sha1(certificate).hexdigest().upper() == options.get('signingCertificate', '').upper(),
            'Export used a different Developer ID certificate')
    expected_profile = options.get('provisioningProfiles', {}).get(bundle)
    require(bool(expected_profile) and profile.get('UUID') == expected_profile,
            'Export used a different provisioning profile')
    require(certificate in profile.get('DeveloperCertificates', []),
            'Exported profile does not authorize the signing certificate')


def command(*args):
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if result.returncode:
        # These commands receive bundle paths, never credentials or note data.
        # Keep the failing operation and bounded stderr so a distribution error
        # can be diagnosed without rebuilding the archive just to reveal it.
        detail = result.stderr.decode(errors='replace').strip()[:2000]
        raise ValueError('Signing verification command failed: '
                         + ' '.join(args[:3]) + ('\n' + detail if detail else ''))
    return result


def extract_leaf_certificate(path):
    with tempfile.TemporaryDirectory(prefix='doompile-signed-certificate-') as directory:
        prefix = str(Path(directory) / 'certificate')
        # The prefix is an optional getopt argument: a separate argv item is
        # interpreted as another code path, rather than as the output prefix.
        command('codesign', '--display', '--extract-certificates=' + prefix, str(path))
        return Path(prefix + '0').read_bytes()


def verify(application, team, options=None, expected_domains=None):
    require(not list(application.glob('Contents/PlugIns/*.appex')),
            'The Mac app must not contain browser extensions')
    command('codesign', '--verify', '--deep', '--strict', str(application))
    bundle = 'app.doompile.macos'
    info = plistlib.loads((application / 'Contents/Info.plist').read_bytes())
    require(info.get('CFBundleIdentifier') == bundle, 'Unexpected application bundle identity')
    signature = command('codesign', '--display', '--verbose=4', str(application)).stderr.decode()
    require('Authority=Developer ID Application:' in signature and 'TeamIdentifier=' + team in signature,
            'Application must use this team\'s Developer ID identity')
    require(re.search(r'flags=0x[0-9a-f]+\([^)]*\bruntime\b', signature) is not None,
            'Application must enable hardened runtime')
    entitlements = plistlib.loads(command('codesign', '--display', '--entitlements', ':-', str(application)).stdout)
    if expected_domains is not None:
        require(set(entitlements.get('com.apple.developer.associated-domains', [])) == set(expected_domains),
                'Associated Domains changed during export')
    require(entitlements.get('com.apple.security.app-sandbox') is not True,
            'Changing the installed host sandbox would relocate its existing data')
    profile_path = application / 'Contents/embedded.provisionprofile'
    domains = entitlements.get('com.apple.developer.associated-domains', [])
    require(not domains or profile_path.is_file(), 'Associated Domains require a provisioning profile')
    require(options is None or profile_path.is_file(), 'Manual export must embed its selected provisioning profile')
    if profile_path.is_file():
        profile = plistlib.loads(command('security', 'cms', '-D', '-i', str(profile_path)).stdout)
        validate_profile(profile, bundle, team, domains)
        if options is not None:
            validate_export_selection(extract_leaf_certificate(application), profile, bundle, options)
    executable = application / 'Contents/MacOS' / info['CFBundleExecutable']
    command('xcrun', 'lipo', str(executable), '-verify_arch', 'arm64', 'x86_64')
    print('Verified Developer ID app, embedded profile, hardened runtime and both Mac architectures.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('application', type=Path)
    parser.add_argument('--team', required=True)
    parser.add_argument('--export-options', type=Path, required=True)
    parser.add_argument('--host-entitlements', type=Path, required=True)
    args = parser.parse_args()
    try:
        expected_domains = plistlib.loads(args.host_entitlements.read_bytes()).get('com.apple.developer.associated-domains', [])
        verify(args.application, args.team, plistlib.loads(args.export_options.read_bytes()), expected_domains)
    except (ValueError, KeyError, OSError, plistlib.InvalidFileException) as error:
        raise SystemExit('Mac signing verification failed: ' + str(error)) from None
