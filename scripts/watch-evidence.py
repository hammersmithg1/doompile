#!/usr/bin/env python3
"""Download one small Watch evidence ZIP through authenticated gh.

Invoke through the configured secret provider. Integrity verification is distinct
from product-test success: producer diagnosticsOnly/releaseProof flags are kept.
Older runs without watch-recording-evidence require their existing diagnostic
collector; this tool never silently downloads the large review archive.
"""
import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import threading
import time
import zipfile

ROOT = Path(__file__).resolve().parents[1]
ARTIFACT = 'watch-recording-evidence'
MAX_ARCHIVE = 32 * 1024 ** 2
MAX_EXTRACTED = 128 * 1024 ** 2
MAX_FILE = 32 * 1024 ** 2
MAX_MEMBERS = 4096
TOP = {'Watch-Recording.json', 'Watch-Driver-Help.txt', 'Watch-System-Inventory.json',
       'Watch-System-Inventory.raw.txt', 'test.log'}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def gh_json(*arguments):
    result = subprocess.run(['gh', *arguments], cwd=ROOT, text=True, capture_output=True, timeout=45)
    require(result.returncode == 0, 'GitHub metadata read failed; response suppressed.')
    return json.loads(result.stdout)


def timestamp(value):
    require(isinstance(value, str) and 0 < len(value) <= 40, 'Missing attempt/artifact timestamp.')
    try:
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        raise ValueError('Malformed attempt/artifact timestamp.') from None
    require(parsed.tzinfo is not None, 'Attempt/artifact timestamps require a timezone.')
    return parsed


def select_artifact(run, attempt, artifacts, repository_id, run_id, commit):
    require(run.get('id') == run_id and run.get('head_sha') == commit, 'Run/source mismatch.')
    require(run.get('repository', {}).get('id') == repository_id and
            run.get('head_repository', {}).get('id') == repository_id, 'Run belongs to another repository or fork.')
    require(run.get('path', '').split('@', 1)[0] in ('.github/workflows/watch.yml', '.github/workflows/web.yml')
            and run.get('event') in ('push', 'workflow_dispatch', 'pull_request'), 'Unexpected Watch workflow identity.')
    require(run.get('status') == 'completed' and type(run.get('run_attempt')) is int and run['run_attempt'] > 0,
            'Select a completed Watch run and attempt.')
    require(attempt.get('id') == run_id and attempt.get('run_attempt') == run['run_attempt'] and
            attempt.get('head_sha') == commit, 'Selected attempt identity mismatch.')
    started = timestamp(attempt.get('run_started_at'))
    available = [row for row in artifacts if row.get('name') == ARTIFACT and row.get('expired') is False]
    # GitHub retains same-name artifacts from earlier attempts. Bind candidates
    # to this explicit attempt before requiring uniqueness; never guess newest.
    matches = [row for row in available if timestamp(row.get('created_at')) >= started]
    require(len(matches) == 1, 'Expected one current-attempt watch-recording-evidence artifact; no large fallback is automatic.')
    artifact = matches[0]
    owner = artifact.get('workflow_run', {})
    require(owner.get('id') == run_id and owner.get('repository_id') == repository_id and
            owner.get('head_repository_id') == repository_id and owner.get('head_sha') == commit,
            'Artifact does not belong to the selected same-repository run/source.')
    require(type(artifact.get('id')) is int and artifact['id'] > 0 and
            type(artifact.get('size_in_bytes')) is int and 0 < artifact['size_in_bytes'] <= MAX_ARCHIVE,
            'Invalid or oversized evidence artifact.')
    require(isinstance(artifact.get('digest'), str) and re.fullmatch(r'sha256:[0-9a-f]{64}', artifact['digest']),
            'Evidence artifact requires a GitHub SHA-256 digest.')
    return artifact


def download(repository, artifact, output):
    # A full SMALL ZIP, not Range requests. The pinned API size is also a hard
    # stream bound; signed URLs/tokens and gh stderr never enter evidence/logs.
    process = subprocess.Popen(['gh', 'api', f'repos/{repository}/actions/artifacts/{artifact["id"]}/zip'],
                               cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    timer = threading.Timer(90, process.kill)
    timer.daemon = True
    timer.start()
    count, digest = 0, hashlib.sha256()
    try:
        with output.open('xb') as stream:
            while True:
                chunk = process.stdout.read(min(65536, artifact['size_in_bytes'] - count + 1))
                if not chunk:
                    break
                count += len(chunk)
                require(count <= artifact['size_in_bytes'], 'Downloaded ZIP exceeds the pinned artifact size.')
                stream.write(chunk)
                digest.update(chunk)
        require(process.wait() == 0, 'Evidence download failed; no diagnostic fallback was attempted.')
        require(count == artifact['size_in_bytes'] and 'sha256:' + digest.hexdigest() == artifact['digest'],
                'Downloaded ZIP size or SHA-256 mismatch.')
    finally:
        timer.cancel()
        if process.poll() is None:
            process.kill()
        process.wait()
        process.stdout.close()


def member_path(member):
    name = member.filename.rstrip('/')
    parts = name.split('/')
    require(name and len(name) <= 4096 and not name.startswith('/') and '\\' not in name and '\0' not in name
            and all(part not in ('', '.', '..') for part in parts), 'Unsafe evidence ZIP path.')
    if len(parts) == 1:
        allowed = name in TOP or member.is_dir() and name in ('Watch-OCR', 'Watch-Recording-attachments')
    elif parts[0] == 'Watch-OCR':
        allowed = member.is_dir() or Path(name).suffix in ('.png', '.json', '.txt')
    elif parts[0] == 'Watch-Recording-attachments':
        allowed = len(parts) == 2 and (Path(name).suffix in ('.png', '.txt', '.mp4') or parts[1] == 'manifest.json')
    else:
        allowed = False
    mode = stat.S_IFMT(member.external_attr >> 16)
    require(allowed and mode in (0, stat.S_IFDIR if member.is_dir() else stat.S_IFREG) and
            not member.flag_bits & 1, 'Unexpected or nonregular evidence ZIP member.')
    require(0 <= member.file_size <= MAX_FILE, 'Evidence ZIP member exceeds its size bound.')
    require(not member.is_dir() or member.file_size == 0, 'Evidence ZIP directories must be empty entries.')
    return name


def extract(archive_path, artifact, destination, commit):
    require(not destination.exists() and not destination.is_symlink(), 'Evidence output must be a new directory.')
    require(archive_path.stat().st_size == artifact['size_in_bytes'], 'Evidence ZIP size mismatch.')
    digest = hashlib.sha256()
    with archive_path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    require('sha256:' + digest.hexdigest() == artifact['digest'], 'Evidence ZIP SHA-256 mismatch.')
    with zipfile.ZipFile(archive_path) as archive:
        members = archive.infolist()
        require(len(members) <= MAX_MEMBERS and sum(member.file_size for member in members) <= MAX_EXTRACTED,
                'Evidence ZIP exceeds extraction bounds.')
        names = {}
        for member in members:
            name = member_path(member)
            require(name not in names, 'Duplicate evidence ZIP path.')
            names[name] = member
        require('Watch-Recording.json' in names and not names['Watch-Recording.json'].is_dir(), 'Watch source summary is missing.')
        destination.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='.watch-evidence-', dir=destination.parent) as temporary:
            staged = Path(temporary) / 'contents'
            staged.mkdir()
            for name, member in names.items():
                target = staged.joinpath(*name.split('/'))
                if member.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                copied = 0
                with archive.open(member) as incoming, target.open('xb') as outgoing:
                    for chunk in iter(lambda: incoming.read(65536), b''):
                        copied += len(chunk)
                        require(copied <= member.file_size, 'Evidence member exceeded its declared size.')
                        outgoing.write(chunk)
                require(copied == member.file_size, 'Truncated evidence ZIP member.')
            summary = json.loads((staged / 'Watch-Recording.json').read_text())
            require(summary.get('source') == commit and summary.get('platform') == 'watchos', 'Watch summary source/platform mismatch.')
            require(type(summary.get('diagnosticsOnly')) is bool and type(summary.get('releaseProof')) is bool,
                    'Watch producer evidence flags are missing.')
            require(not summary['diagnosticsOnly'] or not summary['releaseProof'], 'Discovery-only evidence cannot claim release proof.')
            require(not destination.exists() and not destination.is_symlink(), 'Evidence output appeared during extraction.')
            staged.rename(destination)
    return {'files': sum(not member.is_dir() for member in members), 'diagnosticsOnly': summary['diagnosticsOnly'],
            'releaseProof': summary['releaseProof'], 'producerResult': summary.get('result')}


def collect(run_id, commit, destination, repository=None):
    start = time.monotonic()
    require(type(run_id) is int and run_id > 0 and re.fullmatch(r'[0-9a-f]{40}', commit), 'Supply a positive run and exact source commit.')
    require(not destination.exists() and not destination.is_symlink(), 'Evidence output must be a new directory.')
    if repository:
        require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*', repository), 'Invalid repository name.')
    # gh repo view's `id` is a GraphQL node ID; artifact ownership uses the
    # numeric REST repository ID. Resolve that from the repository API itself.
    repo = gh_json('repo', 'view', *([repository] if repository else []), '--json', 'nameWithOwner')
    repository = repo['nameWithOwner']
    identity = gh_json('api', f'repos/{repository}')
    require(type(identity.get('id')) is int and identity['id'] > 0 and
            identity.get('full_name', '').lower() == repository.lower(), 'Repository identity mismatch.')
    run = gh_json('api', f'repos/{repository}/actions/runs/{run_id}')
    attempt_number = run.get('run_attempt')
    require(type(attempt_number) is int and attempt_number > 0, 'Selected run attempt is missing.')
    attempt = gh_json('api', f'repos/{repository}/actions/runs/{run_id}/attempts/{attempt_number}')
    artifacts, page = [], 1
    while True:
        rows = gh_json('api', f'repos/{repository}/actions/runs/{run_id}/artifacts?per_page=100&page={page}')
        artifacts.extend(rows['artifacts'])
        if len(artifacts) >= rows['total_count']:
            break
        require(rows['artifacts'], 'Incomplete Watch artifact listing.')
        page += 1
    artifact = select_artifact(run, attempt, artifacts, identity['id'], run_id, commit)
    require(not destination.exists() and not destination.is_symlink(), 'Evidence output must be a new directory.')
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.watch-download-', dir=destination.parent) as temporary:
        archive = Path(temporary) / 'evidence.zip'
        download(repository, artifact, archive)
        result = extract(archive, artifact, destination, commit)
    proof = {'schema': 1, 'run': run_id, 'attempt': run['run_attempt'], 'commit': commit, 'repositoryId': identity['id'],
             'attemptStartedAt': attempt['run_started_at'], 'artifactCreatedAt': artifact['created_at'],
             'workflow': run['path'], 'runConclusion': run.get('conclusion'), 'artifactId': artifact['id'],
             'artifactName': ARTIFACT, 'archiveBytes': artifact['size_in_bytes'], 'digest': artifact['digest'],
             'sha256Verified': True, 'zipCRCVerified': True, 'sourceVerified': True, **result,
             'collectorSeconds': round(time.monotonic() - start, 3)}
    (destination / 'collection.json').write_text(json.dumps(proof, indent=2) + '\n')
    return proof


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', required=True, type=int)
    parser.add_argument('--commit', required=True, help='Exact 40-character source SHA of the selected run')
    parser.add_argument('--repo', help='Repository; defaults to gh repository identity for this checkout')
    parser.add_argument('--output', type=Path, help='New output directory; extracted paths are preserved')
    args = parser.parse_args()
    try:
        destination = (args.output or ROOT / '.agents/local/watch-evidence' / str(args.run)).absolute()
        print(json.dumps(collect(args.run, args.commit, destination, args.repo)), flush=True)
    except (ValueError, OSError, KeyError, TypeError, RuntimeError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        # No signed URL, token, response body or raw gh stderr is surfaced.
        parser.exit(1, 'Watch evidence: ' + (str(error) if isinstance(error, ValueError) else type(error).__name__) + '\n')


if __name__ == '__main__':
    main()
