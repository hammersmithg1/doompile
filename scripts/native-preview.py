#!/usr/bin/env python3
"""Run a native UI preview from Linux; collect captures and measured job times.

Authenticate gh through the configured secret provider before invoking this
script. This command never commits, pushes, merges, signs, or publishes an app.
"""
import argparse
from datetime import datetime
import json
import re
from pathlib import Path
import subprocess
import tempfile
import time
import uuid
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[1]


def output(command):
    return subprocess.check_output(command, cwd=ROOT, text=True).strip()


def gh_json(*arguments):
    return json.loads(output(['gh', *arguments]))


def validate_seed_options(platform, seed_run, runner_seed_key, runner_seed_storage_key=None):
    if runner_seed_key:
        if not re.fullmatch(r'[0-9a-f]{64}', runner_seed_key):
            raise ValueError('--runner-seed-key must be an exact SHA-256 cache key.')
        if seed_run or platform == 'both':
            raise ValueError('--runner-seed-key requires one platform and cannot be combined with --seed-run.')
    if runner_seed_storage_key:
        if not runner_seed_key or not re.fullmatch(r'[0-9a-f]{64}', runner_seed_storage_key):
            raise ValueError('--runner-seed-storage-key requires --runner-seed-key and an exact SHA-256 storage key.')


def validate_scenario_options(platform, scenario):
    if scenario in ('task', 'keyboard', 'gestures', 'history', 'share', 'safari', 'safari-recovery') and platform != 'ios':
        raise ValueError(f'--scenario {scenario} requires --platform ios.')


def reusable_preview(repository, ref, commit, platform, scenario):
    """Reuse the latest identical dispatch. Never hide a later failure."""
    query = urlencode(dict(event='workflow_dispatch', branch=ref, head_sha=commit, per_page=50))
    runs = gh_json('api', f'repos/{repository}/actions/workflows/native-preview.yml/runs?{query}')
    title = f'Native preview · {platform} · {scenario} · '
    for run in runs['workflow_runs']:
        if (run['head_sha'] != commit or run['head_branch'] != ref or
                (run.get('head_repository') or {}).get('full_name') != repository or run['event'] != 'workflow_dispatch' or
                not run.get('display_title', '').startswith(title)):
            continue
        if run['status'] in {'in_progress', 'queued', 'requested', 'waiting', 'pending'}:
            return run['id']
        # A fresh external site, rerun attempts and expired evidence need explicit review.
        if (scenario.startswith('safari') or run['status'] != 'completed'
                or run['conclusion'] != 'success' or run['run_attempt'] != 1):
            return None
        artifacts = preview_artifacts(repository, run['id'])
        for surface in (('ios', 'macos') if platform == 'both' else (platform,)):
            if not any(item['name'] == f'native-preview-evidence-{surface}'
                       and item.get('expired') is False for item in artifacts):
                return None
        return run['id']
    return None


def dispatch(ref, platform, scenario, *, seed_run=None, export_shell=False, runner_seed_key=None,
             runner_seed_storage_key=None, fresh=False):
    validate_scenario_options(platform, scenario)
    validate_seed_options(platform, seed_run, runner_seed_key, runner_seed_storage_key)
    if output(['git', 'status', '--porcelain', '--untracked-files=no']):
        raise ValueError('Commit tracked changes before previewing; the runner tests the pushed commit.')
    repository = gh_json('repo', 'view', '--json', 'nameWithOwner')['nameWithOwner']
    remote = gh_json('api', f'repos/{repository}/commits/{ref}')['sha']
    local = output(['git', 'rev-parse', 'HEAD'])
    if remote != local:
        raise ValueError('The selected remote ref differs from local HEAD. Push this candidate or check out the intended commit.')
    if not (fresh or seed_run or export_shell or runner_seed_key):
        existing = reusable_preview(repository, ref, local, platform, scenario)
        if existing:
            print(f'Using preview {existing} for {local[:12]} · {platform} · {scenario}', flush=True)
            return existing
    request = uuid.uuid4().hex[:12]
    arguments = ['gh', 'workflow', 'run', 'native-preview.yml', '--ref', ref,
                    '-f', f'platform={platform}', '-f', f'scenario={scenario}',
                    '-f', f'request_id={request}']
    if seed_run:
        arguments.extend(['-f', f'seed_run={seed_run}'])
    if runner_seed_key:
        arguments.extend(['-f', f'runner_seed_key={runner_seed_key}'])
    if runner_seed_storage_key:
        arguments.extend(['-f', f'runner_seed_storage_key={runner_seed_storage_key}'])
    if export_shell:
        arguments.extend(['-f', 'export_shell=true'])
    subprocess.run(arguments, cwd=ROOT, check=True)
    for _ in range(30):
        runs = gh_json('run', 'list', '--workflow', 'native-preview.yml', '--branch', ref,
                       '--event', 'workflow_dispatch', '--limit', '30',
                       '--json', 'databaseId,displayTitle,headSha')
        matches = [run for run in runs if request in run['displayTitle'] and run['headSha'] == local]
        if len(matches) == 1:
            return matches[0]['databaseId']
        time.sleep(2)
    raise ValueError(f'Dispatch was accepted but run {request} is not visible yet; inspect gh run list.')


def elapsed(start, end):
    if not start or not end or start.startswith('0001') or end.startswith('0001'):
        return None
    return round((datetime.fromisoformat(end.replace('Z', '+00:00')) -
                  datetime.fromisoformat(start.replace('Z', '+00:00'))).total_seconds(), 1)


def require_preview_run(run_id):
    repository = gh_json('repo', 'view', '--json', 'nameWithOwner')['nameWithOwner']
    run = gh_json('api', f'repos/{repository}/actions/runs/{run_id}')
    if run.get('path', '').split('@', 1)[0] != '.github/workflows/native-preview.yml':
        raise ValueError('The selected run is not a Native preview workflow.')
    return repository


def preview_artifacts(repository, run_id):
    artifacts = []
    page = 1
    while True:
        response = gh_json('api', f'repos/{repository}/actions/runs/{run_id}/artifacts?per_page=100&page={page}')
        artifacts.extend(response['artifacts'])
        if len(artifacts) >= response['total_count']:
            return artifacts
        if not response['artifacts']:
            raise ValueError('The preview artifact list is incomplete.')
        page += 1


def select_preview_artifact(artifacts, platform, *, full_diagnostics=False):
    names = [f'native-preview-{platform}'] if full_diagnostics else [
        f'native-preview-evidence-{platform}', f'native-preview-{platform}',
    ]
    for name in names:
        matches = [artifact for artifact in artifacts
                   if artifact.get('name') == name and artifact.get('expired') is False]
        if len(matches) > 1:
            raise ValueError(f'Multiple preview artifacts match {name}.')
        if matches:
            return matches[0]
    raise ValueError(f'No available preview artifact for {platform}.')


def download_preview_artifact(run_id, artifact, directory, platform):
    target = directory / f'native-preview-{platform}'
    if target.is_symlink() or (target.exists() and not target.is_dir()):
        raise ValueError('The preview artifact destination must be a real directory.')
    # Keep prior captures intact if download fails; publish only a complete set.
    with tempfile.TemporaryDirectory(prefix=f'.preview-{platform}-', dir=directory) as temporary:
        staged = Path(temporary) / 'artifact'
        subprocess.run([
            'gh', 'run', 'download', str(run_id), '--name', artifact['name'], '--dir', str(staged),
        ], cwd=ROOT, check=True)
        if not staged.is_dir():
            raise ValueError('The preview artifact download produced no directory.')
        previous = Path(temporary) / 'previous'
        if target.exists():
            target.rename(previous)
        try:
            staged.rename(target)
        except OSError:
            if previous.exists():
                previous.rename(target)
            raise


def collect(run_id, directory, *, full_diagnostics=False):
    repository = require_preview_run(run_id)
    run = gh_json('run', 'view', str(run_id), '--json',
                  'databaseId,headSha,url,status,conclusion,createdAt,startedAt,updatedAt,jobs')
    # gh run view omits individual step timestamps. The Jobs API retains them.
    run['timedJobs'] = gh_json('api', f'repos/{repository}/actions/runs/{run_id}/jobs?per_page=100')['jobs']
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'workflow.json').write_text(json.dumps(run, indent=2) + '\n')
    platforms = [platform for platform in ('ios', 'macos')
                 if any(job.get('name') == f'Preview {platform}' for job in run['timedJobs'])]
    if not platforms:
        raise ValueError('The selected run has no native preview platform jobs.')
    artifacts = preview_artifacts(repository, run_id)
    for platform in platforms:
        artifact = select_preview_artifact(artifacts, platform, full_diagnostics=full_diagnostics)
        download_preview_artifact(run_id, artifact, directory, platform)
    for job in run['timedJobs']:
        total = elapsed(job.get('started_at'), job.get('completed_at'))
        print(f"{job['name']}: {job['conclusion']}, {total}s", flush=True)
        for step in job.get('steps', []):
            duration = elapsed(step.get('started_at'), step.get('completed_at'))
            if duration and duration >= 2:
                print(f"  {duration:>6}s  {step['name']}", flush=True)
    print(f'Artifacts: {directory}', flush=True)
    return run['conclusion'] == 'success'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--platform', choices=('both', 'ios', 'macos'), default='both')
    parser.add_argument('--scenario', choices=('both', 'daily', 'editor', 'keyboard', 'gestures', 'history', 'navigation', 'agents', 'task', 'meeting', 'context', 'agenda', 'library', 'organize', 'tickets', 'integrations', 'links', 'photo', 'files', 'share', 'safari', 'safari-recovery'), default='daily',
                        help='Short UI scenario; keyboard, gestures, task, history, share, safari and safari-recovery require --platform ios')
    parser.add_argument('--ref', help='Pushed branch; defaults to the current branch')
    parser.add_argument('--run', type=int, help='Collect an existing run instead of dispatching')
    parser.add_argument('--fresh', action='store_true',
                        help='Request a separate preview even if this exact run is active or already passed')
    parser.add_argument('--no-wait', action='store_true', help='Print the run URL and return after dispatch')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--full-diagnostics', action='store_true',
                        help='Download complete build logs and XCTest diagnostics instead of the small evidence artifact')
    parser.add_argument('--export-shell', action='store_true', help='Export this successful shell for explicit cross-branch reuse')
    parser.add_argument('--seed-run', type=int, help='Seed an empty cache from an explicitly selected successful exported preview')
    parser.add_argument('--runner-seed-key', help='Reuse an exact verified app cache and compile only a changed XCTest runner')
    parser.add_argument('--runner-seed-storage-key',
                        help='Recover a legacy Actions cache locator; --runner-seed-key still validates its exact contents')
    args = parser.parse_args()
    try:
        if args.seed_run is not None and args.seed_run <= 0:
            raise ValueError('--seed-run must be a positive run ID.')
        if args.run is not None and (args.run <= 0 or args.fresh):
            raise ValueError('--run requires a positive ID and cannot be combined with --fresh.')
        if args.run and (args.seed_run or args.export_shell or args.runner_seed_key or args.runner_seed_storage_key):
            raise ValueError('Seed and export options apply to a new dispatch, not --run.')
        if not args.run:
            validate_scenario_options(args.platform, args.scenario)
        validate_seed_options(args.platform, args.seed_run, args.runner_seed_key, args.runner_seed_storage_key)
        ref = args.ref or output(['git', 'branch', '--show-current'])
        if not ref and not args.run:
            raise ValueError('Detached checkout: pass --ref for a pushed branch.')
        run_id = args.run or dispatch(ref, args.platform, args.scenario,
                                     seed_run=args.seed_run, export_shell=args.export_shell,
                                     runner_seed_key=args.runner_seed_key,
                                     runner_seed_storage_key=args.runner_seed_storage_key, fresh=args.fresh)
        require_preview_run(run_id)
        run = gh_json('run', 'view', str(run_id), '--json', 'url,status')
        print(run['url'], flush=True)
        if args.no_wait:
            return 0
        if run['status'] != 'completed':
            subprocess.run(['gh', 'run', 'watch', str(run_id), '--exit-status', '--interval', '15'], cwd=ROOT)
        directory = args.output or ROOT / '.agents/local/native-preview' / str(run_id)
        return 0 if collect(run_id, directory.resolve(), full_diagnostics=args.full_diagnostics) else 1
    except (ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f'Native preview: {error}\n')


if __name__ == '__main__':
    raise SystemExit(main())
