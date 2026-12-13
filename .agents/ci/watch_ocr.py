"""Host-only, read-only OCR for actual screenshots from the owned Watch runner."""
import hashlib
import json
import math
import os
import stat
from pathlib import Path
import shutil
import select
import threading
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]
STAGES = frozenset(('smart-stack', 'gallery', 'own-gallery', 'edit-stack', 'installed-stack', 'persisted-app'))


def identity(value):
    try:
        return isinstance(value, str) and str(uuid.UUID(value)) == value
    except ValueError:
        return False


def normalize(value):
    return ' '.join(value.casefold().split())


def checked_result(result, image):
    if not isinstance(result, dict) or result.get('schema') != 1 or result.get('coordinateSystem') != 'normalized-bottom-left':
        raise ValueError('Invalid actual Vision result schema')
    data = image.read_bytes(); info = result.get('image', {})
    if not isinstance(info, dict):
        raise ValueError('Invalid OCR image metadata')
    if info.get('sha256') != hashlib.sha256(data).hexdigest() or info.get('bytes') != len(data) or info.get('orientation') != 'up':
        raise ValueError('Vision result does not match the actual screenshot')
    if any(type(info.get(key)) is not int or not 0 < info[key] <= 2048 for key in ('pixelWidth', 'pixelHeight')):
        raise ValueError('Vision image dimensions are invalid')
    observations = result.get('observations')
    if not isinstance(observations, list) or len(observations) > 256:
        raise ValueError('Vision observation count is invalid')
    for item in observations:
        if not isinstance(item, dict) or not isinstance(item.get('normalizedBox'), dict):
            raise ValueError('Invalid OCR observation metadata')
        box = item['normalizedBox']
        numbers = [box.get(key) for key in ('x', 'y', 'width', 'height')]
        confidence = item.get('confidence')
        if (not isinstance(item.get('text'), str) or len(item['text'].encode()) > 4096 or
                any(type(number) not in (int, float) or not math.isfinite(number) for number in numbers + [confidence]) or
                not 0 <= confidence <= 1 or min(numbers) < 0 or box['width'] <= 0 or box['height'] <= 0 or
                box['x'] + box['width'] > 1.000001 or box['y'] + box['height'] > 1.000001):
            raise ValueError('Vision returned invalid text/confidence/unit bounds')
    return result


class VisionWorker:
    """One bounded, serial host process, warmed immediately before the UI tests."""
    def __init__(self, binary, evidence):
        self.binary, self.evidence = Path(binary), Path(evidence)
        self.process = subprocess.Popen([str(binary), '--worker'], stdin=subprocess.PIPE,
                                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
        os.set_blocking(self.process.stdin.fileno(), False)
        self.closed = False
        self.buffer = b''
        self.requests = []
        self.stderr_bytes = 0
        self.stderr_error = None
        self.cleanup_error = None
        self.stderr_thread = threading.Thread(target=self._stderr, daemon=True)
        self.stderr_thread.start()

    def _stderr(self):
        try:
            with (self.evidence / 'worker-stderr.txt').open('xb') as output:
                while True:
                    chunk = os.read(self.process.stderr.fileno(), 4096)
                    if not chunk: break
                    remaining = max(0, 65536 - self.stderr_bytes)
                    if remaining: output.write(chunk[:remaining]); output.flush()
                    self.stderr_bytes += len(chunk)
        except OSError as error:
            self.stderr_error = type(error).__name__
            if self.process.poll() is None: self.process.kill()

    def proof(self):
        return {'processID': self.process.pid, 'persistent': True, 'closed': self.closed,
                'requestCount': len(self.requests), 'requests': self.requests,
                'stderrBytes': self.stderr_bytes, 'stderrTruncated': self.stderr_bytes > 65536,
                'stderrError': self.stderr_error, 'cleanupError': self.cleanup_error, 'returnCode': self.process.poll()}

    def _save(self):
        (self.evidence / 'worker.json').write_text(json.dumps(self.proof(), indent=2) + '\n')

    def close(self, *, failed=False):
        if self.closed: return
        self.closed = True
        try:
            self.process.stdin.close()
            if failed and self.process.poll() is None: self.process.terminate()
            try: self.process.wait(timeout=0.2 if failed else 2)
            except subprocess.TimeoutExpired:
                self.cleanup_error = 'Worker did not stop at its cleanup deadline'
                self.process.kill(); self.process.wait(timeout=0.2)
        finally:
            self.stderr_thread.join(timeout=0.2 if failed else 1)
            # Shutdown can fail only after the final valid response (for
            # example EOF exit3). Validate final state, not a pre-EOF snapshot.
            if self.stderr_thread.is_alive(): self.cleanup_error = 'Worker stderr reader did not finish'
            if self.stderr_error: self.cleanup_error = 'Worker stderr drain failed: ' + self.stderr_error
            if self.process.poll() is None: self.cleanup_error = 'Worker is still running after cleanup'
            elif self.process.returncode != 0 and not failed:
                self.cleanup_error = 'Worker exited nonzero during shutdown: ' + str(self.process.returncode)
            for pipe in (self.process.stdout, self.process.stderr): pipe.close()
            self._save()
        if self.cleanup_error and not failed: raise ValueError(self.cleanup_error)

    def recognize(self, image, overlay, output_json, *, timeout=5, request_id=None):
        key = request_id or str(uuid.uuid4())
        start = time.monotonic()
        try:
            if (self.closed or self.process.poll() is not None or self.stderr_error or not identity(key) or
                    len(self.requests) >= 64 or self.buffer or select.select([self.process.stdout], [], [], 0)[0]):
                raise ValueError('Vision worker is closed, failed, or has unsolicited output')
            payload = (json.dumps({'schema': 1, 'id': key, 'input': str(image.absolute()),
                                  'overlay': str(overlay.absolute())}) + '\n').encode()
            if len(payload) > 8192: raise ValueError('Vision worker input exceeds its bound')
            deadline = start + timeout
            sent = 0
            while sent < len(payload):
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not select.select([], [self.process.stdin], [], remaining)[1]:
                    raise subprocess.TimeoutExpired([str(self.binary), '--worker'], timeout)
                sent += os.write(self.process.stdin.fileno(), payload[sent:])
            while b'\n' not in self.buffer:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not select.select([self.process.stdout], [], [], remaining)[0]:
                    raise subprocess.TimeoutExpired([str(self.binary), '--worker'], timeout)
                chunk = os.read(self.process.stdout.fileno(), 4096)
                if not chunk: raise ValueError('Vision worker terminated before its response')
                self.buffer += chunk
                if len(self.buffer) > 262145: raise ValueError('Vision worker response exceeds 256 KiB')
            line, trailing = self.buffer.split(b'\n', 1)
            self.buffer = b''
            if trailing: raise ValueError('Vision worker emitted unsolicited response bytes')
            envelope = json.loads(line)
            if (not isinstance(envelope, dict) or set(envelope) != {'schema', 'id', 'processID', 'result'} or
                    type(envelope['schema']) is not int or envelope['schema'] != 1 or envelope['id'] != key or
                    type(envelope['processID']) is not int or envelope['processID'] != self.process.pid):
                raise ValueError('Vision worker response identity/schema mismatch')
            result = checked_result(envelope['result'], image)
            if not overlay.is_file(): raise ValueError('Actual OCR overlay was not created')
            output_json.write_text(json.dumps(result) + '\n')
            self.requests.append({'id': key, 'elapsedMs': round((time.monotonic()-start)*1000, 3), 'ok': True})
            self._save()
            return result
        except (ValueError, OSError, subprocess.SubprocessError) as error:
            self.requests.append({'id': key, 'elapsedMs': round((time.monotonic()-start)*1000, 3),
                                  'ok': False, 'errorType': type(error).__name__})
            output_json.write_text(json.dumps({'errorType': type(error).__name__, 'id': key,
                                               'processID': self.process.pid}) + '\n')
            self.close(failed=True)
            raise


def recognize(worker, image, overlay, output_json, *, timeout=5, request_id=None):
    return worker.recognize(image, overlay, output_json, timeout=timeout, request_id=request_id)

def compile_helper(output):
    """Compile the real helper before device mutation, without starting Vision."""
    binary = output / 'WatchOCR'
    source = ROOT / '.agents/ci/watch_ocr.swift'
    subprocess.run(['xcrun', '--sdk', 'macosx', 'swiftc', '-O', str(source), '-o', str(binary)], check=True, timeout=90)
    return binary


def preflight(output, binary):
    """Warm one worker on real fixtures, then retain it for the live UI frames."""
    evidence = output / 'Watch-OCR'; evidence.mkdir(exist_ok=True)
    source = ROOT / '.agents/ci/watch_ocr.swift'
    worker = VisionWorker(binary, evidence)
    try:
        manifest = json.loads((ROOT / '.agents/ci/watch-ocr-fixtures/provenance.json').read_text())
        results = []
        if not isinstance(manifest.get('fixtures'), list) or not manifest['fixtures']:
            raise ValueError('Real OCR preflight fixtures are required')
        for fixture in manifest['fixtures']:
            image = evidence / ('preflight-' + fixture['file'])
            original = ROOT / '.agents/ci/watch-ocr-fixtures' / fixture['file']
            if original.name != fixture['file'] or hashlib.sha256(original.read_bytes()).hexdigest() != fixture['sha256']:
                raise ValueError('Real OCR preflight capture provenance mismatch')
            shutil.copyfile(original, image)
            result = recognize(worker, image, evidence / (image.stem + '-overlay.png'), evidence / (image.stem + '.json'), timeout=15)
            info = result['image']
            if any(info[key] != fixture[key] for key in ('pixelWidth', 'pixelHeight')):
                raise ValueError('Actual OCR preflight capture dimensions changed')
            supported = any(value.split('-')[0] == fixture.get('expectedLanguage', 'en') for value in result['recognitionLanguages'])
            matches = [value for value in result['observations'] if normalize(value['text']) == normalize(fixture['expectedText']) and value['confidence'] >= fixture['minConfidence']]
            if supported and len(matches) != 1:
                raise ValueError('Actual Vision preflight did not uniquely recognize ' + fixture['expectedText'])
            if supported:
                box = matches[0]['normalizedBox']
                if (min(box['x'], box['y']) <= 0 or box['x'] + box['width'] >= 1 or box['y'] + box['height'] >= 1):
                    raise ValueError('Actual Vision preflight target touches an image edge')
            if not supported and fixture.get('expectedLanguage') != 'ru':
                raise ValueError('English OCR support is required')
            results.append({'fixture': fixture['file'], 'expectedLanguage': fixture.get('expectedLanguage'), 'supported': supported, 'matched': len(matches) == 1,
                            'recognitionLanguages': result['recognitionLanguages'], 'matches': matches, 'image': info})
        if not any(item['expectedLanguage'] == 'en' and item['supported'] and item['matched'] for item in results):
            raise ValueError('At least one actual English label must pass OCR preflight')
        proof = {'workerProcessID': worker.process.pid, 'sameWorkerForLiveFrames': True, 'helperSHA256': hashlib.sha256(source.read_bytes()).hexdigest(), 'compiledOnMacHost': True,
                 'realCapturePreflight': results, 'coordinateSystem': 'normalized-bottom-left'}
        (evidence / 'preflight.json').write_text(json.dumps(proof, indent=2) + '\n')
        return worker, evidence, proof
    except BaseException:
        worker.close(failed=True)
        raise


class OCRService:
    def __init__(self, device, runner, nonce, worker, evidence, simctl):
        if not identity(nonce):
            raise ValueError('OCR needs a per-run nonce')
        self.device, self.runner, self.nonce = device, runner, nonce
        self.worker, self.evidence, self.simctl = worker, evidence, simctl
        self.folder = None
        self.cache = {}
        self.lookup = {'attempts': 0, 'timeouts': 0, 'lastError': None, 'located': False}

    def locate(self):
        self.lookup['attempts'] += 1
        try:
            try:
                value = self.simctl('get_app_container', self.device, self.runner, 'data', check=False, timeout=5)
            except subprocess.TimeoutExpired:
                # simctl can stall while XCTest installs its runner. Keep the
                # same per-command limit and the caller's existing 90s deadline.
                self.lookup['timeouts'] += 1
                self.lookup['lastError'] = 'get_app_container timed out after 5 seconds'
                return False
            if value.returncode != 0:
                self.lookup['lastError'] = ('get_app_container returned ' + str(value.returncode) + ': ' + value.stderr)[:1024]
                return False
            container = Path(value.stdout.strip())
            if not container.is_absolute() or not container.is_dir() or self.device.lower() not in {part.lower() for part in container.parts}:
                self.lookup['lastError'] = 'OCR runner container is outside the owned Simulator'
                raise ValueError(self.lookup['lastError'])
            self.folder = container / 'Documents/DoompileWatchOCR'
            self.lookup['located'] = True
            return True
        finally:
            (self.evidence / 'runner-container-lookup.json').write_text(json.dumps(self.lookup, indent=2) + '\n')

    def process(self, request, image):
        allowed = {'schema', 'nonce', 'requestID', 'stage', 'imageName', 'imageSHA256', 'capturedAt', 'pointFrame'}
        if (not isinstance(request, dict) or set(request) != allowed or type(request.get('schema')) is not int or request['schema'] != 1 or
                request.get('nonce') != self.nonce or not identity(request.get('requestID')) or request.get('stage') not in STAGES):
            raise ValueError('Invalid authenticated OCR request')
        key = request['requestID']
        if key in self.cache:
            previous, response = self.cache[key]
            if previous != request:
                raise ValueError('OCR request ID was reused for another frame')
            return response
        if len(self.cache) >= 32 or request['imageName'] != 'frame-' + key + '.png':
            raise ValueError('OCR request frame identity or count is invalid')
        stamp, frame = request['capturedAt'], request['pointFrame']
        if (type(stamp) not in (int, float) or not math.isfinite(stamp) or abs(time.time() - stamp) > 12 or
                not isinstance(frame, dict) or set(frame) != {'x', 'y', 'width', 'height'} or
                any(type(frame[key]) not in (int, float) or not math.isfinite(frame[key]) for key in frame) or
                frame['x'] != 0 or frame['y'] != 0 or frame['width'] != 211 or frame['height'] != 257):
            raise ValueError('OCR frame is stale or not the measured Watch viewport')
        if image.name != request['imageName'] or image.is_symlink() or not image.is_file() or image.stat().st_size > 4 * 1024 * 1024:
            raise ValueError('Invalid bounded OCR screenshot')
        descriptor = os.open(image, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        with os.fdopen(descriptor, 'rb') as stream:
            metadata = os.fstat(stream.fileno())
            if not stat.S_ISREG(metadata.st_mode) or metadata.st_size > 4 * 1024 * 1024:
                raise ValueError('OCR screenshot is not a bounded regular file')
            data = stream.read(4 * 1024 * 1024 + 1)
        if len(data) > 4 * 1024 * 1024:
            raise ValueError('OCR screenshot grew beyond the bounded read')
        if hashlib.sha256(data).hexdigest() != request['imageSHA256']:
            raise ValueError('OCR screenshot hash differs from the runner capture')
        stored = self.evidence / (key + '.png'); stored.write_bytes(data)
        (self.evidence / (key + '-request.json')).write_text(json.dumps(request, indent=2) + '\n')
        response = {'schema': 1, 'nonce': self.nonce, 'requestID': key, 'stage': request['stage'], 'ok': False}
        try:
            result = recognize(self.worker, stored, self.evidence / (key + '-overlay.png'), self.evidence / (key + '-ocr.json'), request_id=key)
            if result['image']['pixelWidth'] != 422 or result['image']['pixelHeight'] != 514:
                raise ValueError('Actual OCR pixels do not match both Watch point scales')
            response.update(ok=True, result=result)
        except (ValueError, OSError, subprocess.SubprocessError) as error:
            response['error'] = str(error)[:4096]
        self.cache[key] = (request, response)
        (self.evidence / (key + '-response.json')).write_text(json.dumps(response, indent=2) + '\n')
        return response

    def poll(self):
        if self.folder is None or not self.folder.exists():
            return
        if self.folder.is_symlink() or self.folder.parent.is_symlink():
            raise ValueError('OCR IPC folder cannot be a symbolic link')
        requests = list(self.folder.glob('request-*.json'))
        if len(requests) > 32:
            raise ValueError('Too many OCR requests')
        for path in requests:
            key = path.stem.removeprefix('request-')
            if not identity(key) or path.is_symlink() or path.stat().st_size > 4096:
                raise ValueError('Invalid OCR request file')
            request = json.loads(path.read_text())
            if request.get('requestID') != key:
                raise ValueError('OCR file identity differs from its request')
            image = self.folder / ('frame-' + key + '.png')
            if not image.resolve().is_relative_to(self.folder.resolve()):
                raise ValueError('OCR screenshot escaped its owned runner folder')
            response = self.process(request, image)
            output = self.folder / ('response-' + key + '.json')
            if output.is_symlink():
                raise ValueError('OCR response cannot be a symbolic link')
            if output.exists():
                continue
            temporary = self.folder / ('response-' + key + '.tmp')
            if temporary.is_symlink():
                raise ValueError('OCR response temporary cannot be a symbolic link')
            temporary.write_text(json.dumps(response)); temporary.replace(output)


def run_tests(command, service):
    process = subprocess.Popen(command); start = time.monotonic(); lookup = start
    try:
        while process.poll() is None:
            if time.monotonic() - start > 360:
                raise TimeoutError('Bounded Watch OCR test runtime exceeded')
            if service.folder is None and time.monotonic() >= lookup:
                if time.monotonic() - start >= 90:
                    raise TimeoutError('Actual owned Watch OCR runner container was not installed')
                service.locate(); lookup = time.monotonic() + 1
                if service.folder is None and time.monotonic() - start > 90:
                    raise TimeoutError('Actual owned Watch OCR runner container was not installed')
            service.poll(); time.sleep(0.1)
        return process.returncode
    finally:
        if process.poll() is None:
            process.terminate()
            try: process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill(); process.wait(timeout=10)
