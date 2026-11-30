import hashlib
import importlib.util
import json
import subprocess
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

    def test_public_preflight_fixtures_preserve_real_source_provenance(self):
        manifest_path = ocr.ROOT/'.agents/ci/watch-ocr-fixtures/provenance.json'
        manifest = json.loads(manifest_path.read_text())
        self.assertGreaterEqual(len(manifest['fixtures']), 2)
        for value in manifest['fixtures']:
            data = (manifest_path.parent/value['file']).read_bytes()
            self.assertEqual(hashlib.sha256(data).hexdigest(), value['sha256'])
            self.assertEqual((value['pixelWidth'], value['pixelHeight']), (422, 514))
            self.assertEqual((value['pointWidth'], value['pointHeight']), (211, 257))
            self.assertTrue(value['source']['run']); self.assertTrue(value['source']['commit'])
        self.assertIn('Featured', [value['expectedText'] for value in manifest['fixtures']])

    def test_point_mapping_bottom_left_has_independent_x_y_scales(self):
        # This is coordinate policy only, never generated OCR/application proof.
        box = {'x': .2, 'y': .7, 'width': .4, 'height': .1}
        x = (box['x']+box['width']/2)*211
        y = (1-box['y']-box['height']/2)*257
        self.assertAlmostEqual(x, 84.4); self.assertAlmostEqual(y, 64.25)


if __name__ == '__main__': unittest.main()
