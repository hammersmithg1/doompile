#!/usr/bin/env python3
"""Verify the exported Developer ID app and Safari extension before publication."""
import argparse
from datetime import datetime, timezone
from pathlib import Path
import plistlib
import re
import subprocess

GROUP_SUFFIX = '.group.app.doompile'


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
    require(identifier.endswith('.' + bundle), 'Provisioning profile does not match the bundle')
    groups = entitlements.get('com.apple.security.application-groups', [])
    require(team + GROUP_SUFFIX in groups or team + '.*' in groups,
            'Provisioning profile does not authorize the shared search settings group')
    domains = entitlements.get('com.apple.developer.associated-domains', [])
    if isinstance(domains, str):
        domains = [domains]
    require(not associated_domains or '*' in domains or all(domain in domains for domain in associated_domains),
            'Provisioning profile does not authorize the associated domains')


def command(*args):
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    require(result.returncode == 0, 'Signing verification command failed: ' + args[0])
    return result


def verify(application, team):
    group = team + GROUP_SUFFIX
    extension = application / 'Contents/PlugIns/DoompileGigaSearch.appex'
    require(extension.is_dir(), 'The Mac Safari search extension is missing')
    command('codesign', '--verify', '--deep', '--strict', str(application))
    version = None
    for path, bundle in ((application, 'app.doompile.macos'), (extension, 'app.doompile.macos.safari')):
        info = plistlib.loads((path / 'Contents/Info.plist').read_bytes())
        require(info.get('CFBundleIdentifier') == bundle, 'Unexpected application or Safari bundle identity')
        require(info.get('DoompileAppGroup') == group, 'App Group setting must match the signing team')
        if version is None:
            version = (info.get('CFBundleShortVersionString'), info.get('CFBundleVersion'))
        require((info.get('CFBundleShortVersionString'), info.get('CFBundleVersion')) == version,
                'Application and Safari extension versions differ')
        signature = command('codesign', '--display', '--verbose=4', str(path)).stderr.decode()
        require('Authority=Developer ID Application:' in signature and 'TeamIdentifier=' + team in signature,
                'Application and extension must use this team\'s Developer ID identity')
        require(re.search(r'flags=0x[0-9a-f]+\([^)]*\bruntime\b', signature) is not None,
                'Application and extension must enable hardened runtime')
        entitlements = plistlib.loads(command('codesign', '--display', '--entitlements', ':-', str(path)).stdout)
        require(entitlements.get('com.apple.security.application-groups') == [group],
                'Shared settings entitlement must match the signing team')
        if path == extension:
            require(entitlements.get('com.apple.security.app-sandbox') is True, 'Safari extension must be sandboxed')
        else:
            require(entitlements.get('com.apple.security.app-sandbox') is not True,
                    'Changing the installed host sandbox would relocate its existing data')
        profile_path = path / 'Contents/embedded.provisionprofile'
        domains = entitlements.get('com.apple.developer.associated-domains', [])
        require(not domains or profile_path.is_file(), 'Associated Domains require a provisioning profile')
        # A team-prefixed Mac group is authorized by the code signature alone.
        # If Xcode embeds a profile for other capabilities, validate it too.
        if profile_path.is_file():
            profile = plistlib.loads(command('security', 'cms', '-D', '-i', str(profile_path)).stdout)
            validate_profile(profile, bundle, team, domains)
        executable = path / 'Contents/MacOS' / info['CFBundleExecutable']
        command('xcrun', 'lipo', str(executable), '-verify_arch', 'arm64', 'x86_64')
    require((extension / 'Contents/Resources/manifest.json').is_file(), 'Safari web resources are missing')
    print('Verified Developer ID app and Safari extension, team-scoped App Group, any embedded profiles, hardened runtime and both Mac architectures.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('application', type=Path)
    parser.add_argument('--team', required=True)
    args = parser.parse_args()
    try:
        verify(args.application, args.team)
    except (ValueError, KeyError, OSError, plistlib.InvalidFileException) as error:
        raise SystemExit('Mac Safari signing verification failed: ' + str(error)) from None
