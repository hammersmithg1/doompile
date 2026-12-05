#!/usr/bin/env python3
"""Materialize the pinned CocoaPods privacy output before preview fingerprinting.

React Native 0.83.10 aggregates privacy reasons across the phone/Watch project
and rewrites the existing Watch manifest during pod install. Normalize that
known generated output first so lookup, sealing and runner refresh use identical
inputs. Separating phone/Watch manifest ownership is a separate source change.
It writes only the prepared checkout; the committed canonical blob remains
unchanged. No native build is started.
"""
import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import stat
import tempfile

ROOT = Path(__file__).resolve().parents[2]
INPUT = Path('apps/watch/DoompileWatch/PrivacyInfo.xcprivacy')
RN_VERSION = '0.83.10'
CANONICAL_SHA256 = 'dc8d7e1f9a7da7f3381f30746b59206ee62ce225b69fe3bcbb66234f8459be35'
GENERATED_SHA256 = '1014eba13b3b856bb58864c4b04d770b45bd042529676f34a99dda7130b114b7'


def digest(value):
    return hashlib.sha256(value).hexdigest()


def normalize(root, platform):
    if platform == 'macos':
        return {'schema': 1, 'platform': platform, 'status': 'not-required', 'changed': False}
    if platform != 'ios':
        raise ValueError('Choose the ios or macos preview platform.')
    root = Path(root)
    package_path = root / 'package.json'
    target = root / INPUT
    if package_path.is_symlink() or target.is_symlink() or any(
            path.is_symlink() for path in target.parents if path != root and root in path.parents):
        raise ValueError('Preview input normalization requires regular source paths.')
    package = json.loads(package_path.read_text())
    dependencies = package.get('dependencies') if isinstance(package, dict) else None
    if not isinstance(dependencies, dict) or dependencies.get('react-native') != RN_VERSION:
        raise ValueError('Review generated preview inputs before changing the exact React Native 0.83.10 pin.')
    original = target.read_bytes()
    before = digest(original)
    if before not in (CANONICAL_SHA256, GENERATED_SHA256):
        raise ValueError('Unknown Watch privacy input; refusing to replace it.')
    privacy = plistlib.loads(original)
    privacy['NSPrivacyAccessedAPITypes'] = [
        {'NSPrivacyAccessedAPIType': 'NSPrivacyAccessedAPICategory' + category,
         'NSPrivacyAccessedAPITypeReasons': [reason]}
        for category, reason in [('FileTimestamp', 'C617.1'), ('UserDefaults', 'CA92.1'),
                                 ('SystemBootTime', '35F9.1')]
    ]
    generated = plistlib.dumps(privacy, sort_keys=False)
    after = digest(generated)
    if after != GENERATED_SHA256:
        raise ValueError('Generated preview privacy bytes differ from the verified CocoaPods output.')
    changed = original != generated
    if changed:
        # All version, source and output guards pass before creating any file.
        # Replace atomically so an interrupted preparation cannot truncate input.
        with tempfile.NamedTemporaryFile(dir=target.parent, prefix='.preview-privacy-', delete=False) as stream:
            temporary = Path(stream.name)
            try:
                stream.write(generated)
                stream.flush()
                temporary.chmod(stat.S_IMODE(target.stat().st_mode))
                temporary.replace(target)
            finally:
                temporary.unlink(missing_ok=True)
    return {'schema': 1, 'platform': platform, 'status': 'normalized' if changed else 'unchanged',
            'changed': changed, 'input': INPUT.as_posix(), 'beforeSHA256': before, 'afterSHA256': after}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('platform', choices=('ios', 'macos'))
    args = parser.parse_args()
    try:
        result = normalize(ROOT, args.platform)
    except (OSError, ValueError, plistlib.InvalidFileException):
        parser.exit(1, 'Preview input normalization rejected an unsupported or unreadable source; no native build started.\n')
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    main()
