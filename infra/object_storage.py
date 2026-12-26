"""Pin the managed S3 namespace across releases and perform a checked cutover."""
import json
from pathlib import Path
import re
import subprocess
from urllib.parse import urlsplit


FIELDS = ('ENDPOINT', 'REGION', 'BUCKET', 'ACCESS_KEY', 'SECRET_KEY')


def managed_settings(settings, prefix, pinned=None):
    """The target in runtime contains only public infrastructure identifiers."""
    values = {key: settings.get('DOOMPILE_REMOTE_S3_' + key) for key in FIELDS}
    if not all(values.values()):
        raise RuntimeError('Missing managed storage settings in the secret provider.')
    endpoint = urlsplit(values['ENDPOINT'])
    if (endpoint.scheme != 'https' or not endpoint.hostname or endpoint.username is not None
            or endpoint.query or endpoint.fragment or endpoint.path not in ('', '/')):
        raise RuntimeError('Expected an HTTPS storage origin.')
    if not re.fullmatch(r'[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]', values['BUCKET']) or '..' in values['BUCKET']:
        raise RuntimeError('Invalid managed bucket.')
    target = {key: values[key] for key in ('ENDPOINT', 'REGION', 'BUCKET')}
    target['PREFIX'] = prefix
    if pinned is not None and pinned != target:
        raise RuntimeError('The configured object namespace differs from the active release.')
    return target, values


def app_settings(remote):
    # Explicitly clear any inherited app-only overrides on staging.
    return {'DOOMPILE_APP_S3_' + key: (remote or {}).get(key, '') for key in FIELDS}


def transfer(settings, remote, prefix, image, *, reverse=False, evidence=None, snapshot=None, retire=False):
    """The image sees only service keys. Evidence never leaves the operator process."""
    if not re.fullmatch(r'sha256:[a-f0-9]{64}', image):
        raise RuntimeError('An immutable image ID is required for storage migration.')
    variables = {'DOOMPILE_S3_' + key: value for key, value in remote.items() if key in FIELDS}
    variables.update({
        'DOOMPILE_S3_BUCKET_PREFIX': prefix,
        'DOOMPILE_LOCAL_S3_ENDPOINT': 'http://s3:9000',
        'DOOMPILE_LOCAL_S3_ACCESS_KEY': settings['DOOMPILE_S3_ACCESS_KEY'],
        'DOOMPILE_LOCAL_S3_SECRET_KEY': settings['DOOMPILE_S3_SECRET_KEY'],
    })
    args = ['docker', 'run', '--rm', '--init', '-i', '--read-only', '--network', 'doompile-prod_default',
            '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '512m']
    for key in variables:
        args.extend(['-e', key])
    args.extend([image, 'node', '/app/infra/migrate-s3.mjs'])
    if reverse:
        args.append('--to-local')
    if retire:
        if reverse or evidence is not None or not snapshot:
            raise RuntimeError('A verified managed snapshot is required to retire local copies.')
        manifest = json.loads((Path(snapshot) / 's3/managed.json').read_text())
        if manifest['version'] != 1 or manifest['bucket'] != remote['BUCKET']:
            raise RuntimeError('The verified snapshot belongs to another namespace.')
        evidence = [[item['bucket'] + '/' + item['key'], {'size': item['size']}]
                    for item in manifest['objects']]
        args.append('--retire-local-copies')
    client = {name: settings[name] for name in ('PATH', 'HOME', 'DOCKER_HOST') if name in settings}
    result = subprocess.run(args, text=True, input=json.dumps(evidence or []),
                            env={**client, **variables}, capture_output=True, timeout=3600)
    if result.returncode:
        raise RuntimeError('S3 migration failed. Check source, service permissions and object integrity.')
    rows = json.loads(result.stdout)
    verified = {name: entry['size'] for name, entry in rows}
    if snapshot and not retire:
        directory = Path(snapshot) / 's3'
        if reverse:
            objects = json.loads((directory / 'managed.json').read_text())['objects']
            expected = {item['bucket'] + '/' + item['key']: item['size'] for item in objects}
        else:
            expected = {path.parent.name + '/' + path.name: path.stat().st_size
                        for path in directory.glob('*/*')}
        if any(verified.get(key) != size for key, size in expected.items()):
            raise RuntimeError('S3 transfer missed an object required by the verified backup.')
    print(json.dumps({'objectsVerified': len(verified), 'bytesVerified': sum(verified.values()),
                      'destination': 'local' if reverse else 'managed',
                      'retiredLocalCopies': retire}), flush=True)
    return rows
