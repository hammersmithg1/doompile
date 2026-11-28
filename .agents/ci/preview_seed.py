#!/usr/bin/env python3
"""Validate an explicitly selected preview seed and its downloaded ZIP offline."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
import zipfile


WORKFLOW = '.github/workflows/native-preview.yml'
ARCHIVE = 'native-shell.tar.gz'
KIND = 'doompile-native-preview-seed'


def require(condition, message):
    if not condition:
        raise ValueError(message)


def positive_integer(value):
    return type(value) is int and value > 0


def artifact_name(platform, attempt):
    return f'native-preview-shell-{platform}-{attempt}'


def select_seed(run, artifacts, platform, repository_id):
    require(platform in ('ios', 'macos'), 'Unexpected preview platform.')
    require(positive_integer(repository_id), 'Repository ID must be positive.')
    require(isinstance(run, dict) and isinstance(artifacts, dict), 'Invalid GitHub response.')
    require(positive_integer(run.get('id')) and positive_integer(run.get('run_attempt')),
            'Invalid preview run or attempt.')
    require(run.get('status') == 'completed' and run.get('conclusion') == 'success',
            'The selected preview run must be completed and successful.')
    require(run.get('event') == 'workflow_dispatch' and run.get('path') == WORKFLOW,
            'The selected run must be the manually dispatched Native preview workflow.')
    require(isinstance(run.get('repository'), dict)
            and run['repository'].get('id') == repository_id
            and isinstance(run.get('head_repository'), dict)
            and run['head_repository'].get('id') == repository_id,
            'The preview run must belong to the same repository, not a fork.')
    commit = run.get('head_sha')
    require(isinstance(commit, str) and re.fullmatch(r'[0-9a-f]{40}', commit),
            'The preview run must identify an exact source commit.')
    rows = artifacts.get('artifacts')
    require(isinstance(rows, list) and all(isinstance(row, dict) for row in rows),
            'Invalid artifact response.')
    require(type(artifacts.get('total_count')) is int and artifacts['total_count'] == len(rows),
            'The complete artifact list is required; pagination cannot be omitted.')
    expected_name = artifact_name(platform, run['run_attempt'])
    matching = [row for row in rows if row.get('name') == expected_name]
    require(len(matching) == 1, 'Expected exactly one artifact for this platform and run attempt.')
    artifact = matching[0]
    require(artifact.get('expired') is False, 'The selected seed artifact has expired.')
    require(positive_integer(artifact.get('id')) and positive_integer(artifact.get('size_in_bytes')),
            'Invalid seed artifact identity or size.')
    digest = artifact.get('digest')
    require(isinstance(digest, str) and re.fullmatch(r'sha256:[0-9a-f]{64}', digest),
            'The seed artifact requires a GitHub SHA-256 digest.')
    owner = artifact.get('workflow_run')
    require(isinstance(owner, dict) and owner.get('id') == run['id']
            and owner.get('repository_id') == repository_id
            and owner.get('head_repository_id') == repository_id
            and owner.get('head_sha') == commit,
            'The artifact does not belong to the selected same-repository run and commit.')
    return {
        'schema': 1, 'kind': KIND, 'platform': platform,
        'repository_id': repository_id, 'run': run['id'], 'attempt': run['run_attempt'],
        'commit': commit, 'artifact_id': artifact['id'], 'artifact_name': expected_name,
        'artifact_size': artifact['size_in_bytes'], 'digest': digest,
    }


def validate_seed(seed):
    require(isinstance(seed, dict) and seed.get('schema') == 1 and seed.get('kind') == KIND,
            'Not a validated native preview seed.')
    require(seed.get('platform') in ('ios', 'macos')
            and all(positive_integer(seed.get(key)) for key in
                    ('repository_id', 'run', 'attempt', 'artifact_id', 'artifact_size')),
            'Invalid native preview seed metadata.')
    require(seed.get('artifact_name') == artifact_name(seed['platform'], seed['attempt']),
            'Seed artifact name does not match its platform and attempt.')
    require(isinstance(seed.get('commit'), str) and re.fullmatch(r'[0-9a-f]{40}', seed['commit'])
            and isinstance(seed.get('digest'), str)
            and re.fullmatch(r'sha256:[0-9a-f]{64}', seed['digest']),
            'Invalid seed commit or digest.')


def checksum(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return 'sha256:' + digest.hexdigest()


def extract_seed(archive_path, seed, destination):
    validate_seed(seed)
    archive_path = Path(archive_path)
    destination = Path(destination).absolute()
    require(archive_path.is_file() and not archive_path.is_symlink(),
            'The downloaded seed ZIP must be a regular file.')
    require(not destination.exists() and not destination.is_symlink(),
            'Seed extraction requires a new output directory.')
    require(archive_path.stat().st_size == seed['artifact_size']
            and checksum(archive_path) == seed['digest'],
            'Downloaded seed ZIP does not match the GitHub artifact digest and size.')
    with zipfile.ZipFile(archive_path) as archive:
        members = archive.infolist()
        require(len(members) == 1, 'Seed ZIP must contain exactly one file.')
        member = members[0]
        mode = stat.S_IFMT(member.external_attr >> 16)
        require(member.filename == ARCHIVE and not member.is_dir()
                and mode in (0, stat.S_IFREG) and not member.external_attr & 0x10
                and not member.flag_bits & 1 and member.file_size > 0,
                'Seed ZIP must contain only the regular native-shell.tar.gz file.')
        destination.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='.preview-seed-', dir=destination.parent) as temporary:
            staged = Path(temporary) / 'seed'
            staged.mkdir()
            # Stream through ZipFile so CRC validation finishes before publishing.
            with archive.open(member) as source, (staged / ARCHIVE).open('xb') as target:
                shutil.copyfileobj(source, target, length=1024 * 1024)
            require((staged / ARCHIVE).stat().st_size == member.file_size,
                    'Seed ZIP member is truncated.')
            require(not destination.exists() and not destination.is_symlink(),
                    'Seed output appeared during extraction.')
            staged.rename(destination)
    return {'archive': str(destination / ARCHIVE), 'run': seed['run'],
            'artifact_id': seed['artifact_id'], 'digest': seed['digest']}


def read_json(path):
    return json.loads(Path(path).read_text())


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, prefix='.seed-', delete=False) as stream:
        temporary = Path(stream.name)
        try:
            json.dump(value, stream, sort_keys=True, indent=2)
            stream.write('\n')
            stream.close()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    select = commands.add_parser('select')
    select.add_argument('run_json', type=Path)
    select.add_argument('artifacts_json', type=Path)
    select.add_argument('platform', choices=('ios', 'macos'))
    select.add_argument('repository_id', type=int)
    select.add_argument('output_json', type=Path)
    extract = commands.add_parser('extract')
    extract.add_argument('zip', type=Path)
    extract.add_argument('seed_json', type=Path)
    extract.add_argument('output_dir', type=Path)
    args = parser.parse_args()
    try:
        if args.command == 'select':
            result = select_seed(read_json(args.run_json), read_json(args.artifacts_json),
                                 args.platform, args.repository_id)
            write_json(args.output_json, result)
        else:
            result = extract_seed(args.zip, read_json(args.seed_json), args.output_dir)
        print(json.dumps(result, sort_keys=True))
    except (OSError, ValueError, TypeError, KeyError, zipfile.BadZipFile, RuntimeError) as error:
        parser.exit(1, 'Native preview seed: ' + str(error) + '\n')


if __name__ == '__main__':
    main()
