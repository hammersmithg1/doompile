import hashlib
import importlib.util
import json
import subprocess
import sys
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
import uuid
from unittest.mock import Mock, patch

SPEC = importlib.util.spec_from_file_location('ocr_host', Path(__file__).resolve().parents[1] / '.agents/ci/watch_ocr.py')
ocr = importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(ocr)


class WatchOCRTests(unittest.TestCase):
    def result(self, image):
        data = image.read_bytes()
        return {'schema': 1, 'coordinateSystem': 'normalized-bottom-left',
                'image': {'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data), 'orientation': 'up', 'pixelWidth': 422, 'pixelHeight': 514},
                'recognitionLanguages': ['en-US'], 'observations': [{'text': 'Doompile', 'confidence': .99,
                    'normalizedBox': {'x': .1, 'y': .4, 'width': .3, 'height': .1}}]}

    def test_actual_image_hash_and_finite_unit_bounds_are_required(self):
        with tempfile.TemporaryDirectory() as directory:
            image = Path(directory)/'frame.png'; image.write_bytes(b'unit-image-bytes')
            value = self.result(image)
            self.assertEqual(ocr.checked_result(value, image), value)
            for wrong in [{'sha256': 'foreign'}, {'pixelWidth': 0}, {'orientation': 'down'}]:
                with self.subTest(wrong=wrong), self.assertRaises(ValueError):
                    ocr.checked_result({**value, 'image': {**value['image'], **wrong}}, image)
            for box in [{'x': float('nan')}, {'y': -.1}, {'width': 2}, {'height': 0}]:
                bad = {**value['observations'][0], 'normalizedBox': {**value['observations'][0]['normalizedBox'], **box}}
                with self.subTest(box=box), self.assertRaises(ValueError):
                    ocr.checked_result({**value, 'observations': [bad]}, image)

    def fixture(self, directory):
        root = Path(directory); nonce = str(uuid.uuid4()); key = str(uuid.uuid4())
        image = root/('frame-'+key+'.png'); image.write_bytes(b'owned-unit-frame')
        service = ocr.OCRService(str(uuid.uuid4()), 'actual.runner.xctrunner', nonce, root/'OCR', root, None)
        request = {'schema': 1, 'nonce': nonce, 'requestID': key, 'stage': 'gallery', 'imageName': image.name,
                   'imageSHA256': hashlib.sha256(image.read_bytes()).hexdigest(), 'capturedAt': time.time(),
                   'pointFrame': {'x': 0, 'y': 0, 'width': 211, 'height': 257}}
        return service, request, image

    def test_authenticated_owned_frame_gets_cached_actual_ocr_only_once(self):
        with tempfile.TemporaryDirectory() as directory:
            service, request, image = self.fixture(directory)
            request['stage'] = 'persisted-app'
            result = self.result(image)
            with patch.object(ocr, 'recognize', return_value=result) as recognize:
                first = service.process(request, image)
                self.assertEqual(service.process(request, image), first)
            self.assertTrue(first['ok']); self.assertEqual(recognize.call_count, 1)
            self.assertEqual(first['result']['image']['sha256'], request['imageSHA256'])
            with self.assertRaisesRegex(ValueError, 'reused'):
                service.process({**request, 'stage': 'installed-stack'}, image)

    def test_foreign_nonce_arbitrary_command_path_stage_and_old_frame_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            service, request, image = self.fixture(directory)
            for change in [{'nonce': str(uuid.uuid4())}, {'action': 'openurl'}, {'imageName': '../outside.png'},
                           {'stage': 'untrusted'}, {'capturedAt': time.time()-30}, {'schema': True},
                           {'imageSHA256': 'foreign'}, {'pointFrame': {'x': 1, 'y': 0, 'width': 211, 'height': 257}}]:
                with self.subTest(change=change), patch.object(ocr, 'recognize') as recognize:
                    with self.assertRaises(ValueError): service.process({**request, **change}, image)
                    recognize.assert_not_called()

    def test_failed_actual_ocr_never_becomes_success_or_retry_tap(self):
        with tempfile.TemporaryDirectory() as directory:
            service, request, image = self.fixture(directory)
            with patch.object(ocr, 'recognize', side_effect=ValueError('actual Vision error')) as recognize:
                response = service.process(request, image)
                self.assertFalse(response['ok']); self.assertIn('actual Vision error', response['error'])
                self.assertEqual(service.process(request, image), response)
            self.assertEqual(recognize.call_count, 1)

    def test_transient_container_timeout_retries_until_actual_owned_runner_appears(self):
        with tempfile.TemporaryDirectory() as directory:
            service, _, _ = self.fixture(directory)
            container = Path(directory)/service.device; container.mkdir()
            service.simctl = Mock(side_effect=[subprocess.TimeoutExpired('simctl', 5),
                SimpleNamespace(returncode=1, stdout='', stderr='not installed yet'),
                SimpleNamespace(returncode=0, stdout=str(container), stderr='')])
            clock = [0.0]
            process = Mock(returncode=0)
            process.poll.side_effect = lambda: 0 if service.folder is not None else None
            def advance(seconds): clock[0] += 1
            with patch.object(ocr.subprocess, 'Popen', return_value=process), \
                    patch.object(ocr.time, 'monotonic', side_effect=lambda: clock[0]), \
                    patch.object(ocr.time, 'sleep', side_effect=advance):
                self.assertEqual(ocr.run_tests(['fixed-xcodebuild'], service), 0)
            self.assertEqual(service.simctl.call_count, 3)
            self.assertTrue(all(call.kwargs['timeout'] == 5 for call in service.simctl.call_args_list))
            self.assertEqual(service.folder, container/'Documents/DoompileWatchOCR')
            proof = json.loads((Path(directory)/'runner-container-lookup.json').read_text())
            self.assertEqual(proof['timeouts'], 1); self.assertEqual(proof['attempts'], 3)
            self.assertTrue(proof['located']); process.terminate.assert_not_called()

    def test_repeated_container_timeouts_stop_at_original_discovery_deadline(self):
        with tempfile.TemporaryDirectory() as directory:
            service, _, _ = self.fixture(directory)
            service.simctl = Mock(side_effect=subprocess.TimeoutExpired('simctl', 5))
            clock = [0.0]; process = Mock(); process.poll.return_value = None
            def advance(seconds): clock[0] += 30
            with patch.object(ocr.subprocess, 'Popen', return_value=process), \
                    patch.object(ocr.time, 'monotonic', side_effect=lambda: clock[0]), \
                    patch.object(ocr.time, 'sleep', side_effect=advance):
                with self.assertRaisesRegex(TimeoutError, 'runner container was not installed'):
                    ocr.run_tests(['fixed-xcodebuild'], service)
            self.assertEqual(clock[0], 90); self.assertEqual(service.simctl.call_count, 3)
            process.terminate.assert_called_once(); process.wait.assert_called_once_with(timeout=10)
            proof = json.loads((Path(directory)/'runner-container-lookup.json').read_text())
            self.assertEqual(proof['timeouts'], 3); self.assertFalse(proof['located'])

    def protocol_worker(self, directory, mode='good'):
        # A real child process tests framing/lifecycle only; no fake Vision/UI proof.
        root = Path(directory); executable = root/'worker.py'
        executable.write_text('#!' + sys.executable + '\n' + """import hashlib,json,os,sys,time
from pathlib import Path
mode = """ + repr(mode) + """
for line in sys.stdin:
    request=json.loads(line)
    if mode=='timeout': time.sleep(3)
    if mode=='death': sys.exit(3)
    if mode=='malformed': print('{bad-json}',flush=True); continue
    if mode=='oversized': print('x'*262146,flush=True); continue
    if mode=='stderr': os.write(2,b'x'*100000)
    image=Path(request['input']); data=image.read_bytes()
    Path(request['overlay']).write_bytes(b'protocol-overlay-only')
    result={'schema':1,'coordinateSystem':'normalized-bottom-left',
      'image':{'pixelWidth':422,'pixelHeight':514,'orientation':'up','bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()},
      'recognitionLanguages':['en-US'],'observations':[]}
    response={'schema':1,'id':request['id'],'processID':os.getpid(),'result':result}
    if mode=='wrong-id': response['id']='00000000-0000-0000-0000-000000000000'
    if mode=='wrong-pid': response['processID']+=1
    encoded=json.dumps(response)+'\\n'
    if mode=='partial':
      mid=len(encoded)//2;sys.stdout.write(encoded[:mid]);sys.stdout.flush();time.sleep(.01);sys.stdout.write(encoded[mid:]);sys.stdout.flush()
    else: sys.stdout.write(encoded);sys.stdout.flush()
if mode=='eof3': sys.exit(3)
""")
        executable.chmod(0o700)
        image=root/'actual-protocol-input.png'; image.write_bytes(b'unit-protocol-frame')
        return ocr.VisionWorker(executable,root),image

    def test_prewarm_and_live_requests_share_one_process_and_match_ids(self):
        with tempfile.TemporaryDirectory() as directory:
            worker,image=self.protocol_worker(directory, 'partial'); root=Path(directory)
            try:
                pid=worker.process.pid
                for index in range(2):
                    result=worker.recognize(image,root/f'overlay-{index}.png',root/f'result-{index}.json',timeout=2)
                    self.assertEqual(result['image']['sha256'],hashlib.sha256(image.read_bytes()).hexdigest())
                    self.assertEqual(worker.process.pid,pid)
                self.assertEqual(len(worker.requests),2)
                self.assertNotEqual(worker.requests[0]['id'],worker.requests[1]['id'])
            finally: worker.close()
            self.assertIsNotNone(worker.process.poll()); self.assertTrue(worker.closed)
            self.assertEqual(json.loads((root/'worker.json').read_text())['processID'],pid)

    def test_worker_timeout_terminates_and_cannot_reuse_a_late_response(self):
        with tempfile.TemporaryDirectory() as directory:
            worker,image=self.protocol_worker(directory,'timeout');root=Path(directory)
            with self.assertRaises(subprocess.TimeoutExpired):
                worker.recognize(image,root/'overlay.png',root/'result.json',timeout=.05)
            self.assertTrue(worker.closed);self.assertIsNotNone(worker.process.poll())
            with self.assertRaises(ValueError):
                worker.recognize(image,root/'overlay2.png',root/'result2.json',timeout=.05)

    def test_worker_malformed_mismatched_oversized_or_dead_responses_fail_closed(self):
        for mode in ('malformed','wrong-id','wrong-pid','oversized','death'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as directory:
                worker,image=self.protocol_worker(directory,mode);root=Path(directory)
                with self.assertRaises(ValueError):
                    worker.recognize(image,root/'overlay.png',root/'result.json',timeout=2)
                self.assertTrue(worker.closed);self.assertIsNotNone(worker.process.poll())

    def test_worker_nonzero_exit_after_valid_response_is_rejected_during_close(self):
        with tempfile.TemporaryDirectory() as directory:
            worker,image=self.protocol_worker(directory,'eof3');root=Path(directory)
            worker.recognize(image,root/'overlay.png',root/'result.json',timeout=2)
            with self.assertRaisesRegex(ValueError,'exited nonzero'):
                worker.close()
            self.assertEqual(worker.process.returncode,3)
            self.assertIn('nonzero',worker.proof()['cleanupError'])

    def test_worker_rechecks_late_stderr_failure_and_drain_completion(self):
        for fault in ('late-stderr','reader-alive'):
            with self.subTest(fault=fault), tempfile.TemporaryDirectory() as directory:
                worker,image=self.protocol_worker(directory);root=Path(directory)
                worker.recognize(image,root/'overlay.png',root/'result.json',timeout=2)
                original_wait=worker.process.wait
                def waited(*args,**kwargs):
                    result=original_wait(*args,**kwargs)
                    if fault=='late-stderr': worker.stderr_error='late-unit-failure'
                    return result
                with patch.object(worker.process,'wait',side_effect=waited), \
                        patch.object(worker.stderr_thread,'is_alive',return_value=fault=='reader-alive'):
                    with self.assertRaisesRegex(ValueError,'stderr'):
                        worker.close()
                self.assertIsNotNone(worker.process.poll())

    def test_worker_stderr_is_drained_without_exceeding_retained_byte_bound(self):
        with tempfile.TemporaryDirectory() as directory:
            worker,image=self.protocol_worker(directory,'stderr');root=Path(directory)
            try: worker.recognize(image,root/'overlay.png',root/'result.json',timeout=2)
            finally: worker.close()
            self.assertEqual((root/'worker-stderr.txt').stat().st_size,65536)
            self.assertTrue(worker.proof()['stderrTruncated'])

    def test_public_preflight_fixtures_preserve_real_source_provenance(self):
        manifest_path = ocr.ROOT/'.agents/ci/watch-ocr-fixtures/provenance.json'
        manifest = json.loads(manifest_path.read_text())
        self.assertGreaterEqual(len(manifest['fixtures']), 3)
        for value in manifest['fixtures']:
            data = (manifest_path.parent/value['file']).read_bytes()
            self.assertEqual(hashlib.sha256(data).hexdigest(), value['sha256'])
            self.assertEqual(data[:8], b'\x89PNG\r\n\x1a\n')
            self.assertEqual((int.from_bytes(data[16:20], 'big'), int.from_bytes(data[20:24], 'big')),
                             (value['pixelWidth'], value['pixelHeight']))
            self.assertEqual((value['pixelWidth'], value['pixelHeight']), (422, 514))
            self.assertEqual((value['pointWidth'], value['pointHeight']), (211, 257))
            self.assertTrue(value['source']['run']); self.assertTrue(value['source']['commit'])
        self.assertIn('Featured', [value['expectedText'] for value in manifest['fixtures']])
        self.assertIn(('installed-stack.png', 'Doompile'),
                      [(v['file'], v['expectedText']) for v in manifest['fixtures']])

    def test_preflight_cannot_authorize_an_edge_label(self):
        def clipped(worker, image, *args, **kwargs):
            value = self.result(image)
            word = value['observations'][0]
            word['text'] = {'preflight-featured.png': 'Featured', 'preflight-installed-stack.png': 'Doompile'}.get(image.name, 'Записать встречу')
            word['normalizedBox']['x'] = 0
            return value

        with tempfile.TemporaryDirectory() as directory, patch.object(ocr, 'VisionWorker') as worker, \
                patch.object(ocr, 'recognize', side_effect=clipped):
            with self.assertRaisesRegex(ValueError, 'image edge'):
                ocr.preflight(Path(directory), None)
            worker.return_value.close.assert_called_once_with(failed=True)

    def test_point_mapping_bottom_left_has_independent_x_y_scales(self):
        # This is coordinate policy only, never generated OCR/application proof.
        box = {'x': .2, 'y': .7, 'width': .4, 'height': .1}
        x = (box['x']+box['width']/2)*211
        y = (1-box['y']-box['height']/2)*257
        self.assertAlmostEqual(x, 84.4); self.assertAlmostEqual(y, 64.25)


if __name__ == '__main__': unittest.main()
