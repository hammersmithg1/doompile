# Require Apple's positive receipt: altool can return zero for a 409.
import json
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone


def require_upload_success(returncode, output):
    if returncode:
        raise RuntimeError('altool failed with exit code ' + str(returncode))
    try:
        receipt = json.loads(output)
    except (ValueError, TypeError):
        raise RuntimeError('altool did not return a JSON upload receipt') from None
    if not isinstance(receipt, dict) or receipt.get('product-errors') or receipt.get('errors'):
        raise RuntimeError('Apple rejected the upload; do not wait for processing')
    success = receipt.get('success-message')
    if not isinstance(success, str) or not success.strip():
        raise RuntimeError('Apple did not confirm a successful upload')
    return receipt


def validate_manifest(manifest_bytes, filename):
    manifest = json.loads(manifest_bytes)
    if (not isinstance(manifest, dict) or manifest.get('platform') != 'ios' or manifest.get('file') != filename
            or not re.fullmatch(r'[0-9a-f]{40}', manifest.get('commit', ''))
            or not isinstance(manifest.get('version'), str) or not manifest['version']
            or not isinstance(manifest.get('build'), str) or not manifest['build']):
        raise RuntimeError('The upload source manifest is invalid')
    return manifest


def upload_receipt(receipt, manifest_bytes, filename):
    details = receipt.get('details')
    identifier = details.get('delivery-uuid') if isinstance(details, dict) else None
    if (not isinstance(identifier, str) or not re.fullmatch(
            r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', identifier)
            or identifier.replace('-', '') == '0' * 32):
        raise RuntimeError('Apple did not return a valid delivery UUID')
    manifest = validate_manifest(manifest_bytes, filename)
    return {'schema': 1, 'platform': 'ios', 'commit': manifest['commit'],
            'version': manifest['version'], 'buildNumber': manifest['build'],
            'deliveryUUID': identifier.lower(), 'manifestSHA256': hashlib.sha256(manifest_bytes).hexdigest(),
            'recordedAt': datetime.now(timezone.utc).isoformat()}


def main():
    archive = Path(sys.argv[1])
    sidecar = archive.with_name('TestFlight-upload.json')
    sidecar.unlink(missing_ok=True)
    manifest_bytes = archive.with_name('release.json').read_bytes()
    validate_manifest(manifest_bytes, archive.name)
    result = subprocess.run([
        'xcrun', 'altool', '--upload-app', '--type', 'ios', '--file', str(archive),
        '--apiKey', os.environ['APP_STORE_CONNECT_KEY_ID'],
        '--apiIssuer', os.environ['APP_STORE_CONNECT_ISSUER_ID'],
        '--output-format', 'json',
    ], capture_output=True, text=True, timeout=900)
    print(result.stdout, end='', flush=True)
    print(result.stderr, end='', file=sys.stderr, flush=True)
    receipt = upload_receipt(require_upload_success(result.returncode, result.stdout), manifest_bytes, archive.name)
    with tempfile.NamedTemporaryFile(mode='w', dir=sidecar.parent, prefix='.testflight-upload-', delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(json.dumps(receipt, indent=2) + '\n')
            stream.flush()
            os.fsync(stream.fileno())
            temporary.replace(sidecar)
        finally:
            temporary.unlink(missing_ok=True)


if __name__ == '__main__':
    main()
