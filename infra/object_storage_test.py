import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, call

import manage
from object_storage import app_settings, managed_settings, transfer


PREFIX = 'doompile-prod'
IMAGE = 'sha256:' + '3' * 64
OLD_IMAGE = 'sha256:' + '2' * 64
SETTINGS = {
    'DOOMPILE_REMOTE_S3_ENDPOINT': 'https://storage.example.test',
    'DOOMPILE_REMOTE_S3_REGION': 'test-1',
    'DOOMPILE_REMOTE_S3_BUCKET': 'drive-test',
    'DOOMPILE_REMOTE_S3_ACCESS_KEY': 'service-id',
    'DOOMPILE_REMOTE_S3_SECRET_KEY': 'service-secret',
    'DOOMPILE_S3_ACCESS_KEY': 'local-id',
    'DOOMPILE_S3_SECRET_KEY': 'local-secret',
    'CLOUD_RU_API_KEY_ID': 'unused-admin',
    'CLOUD_RU_API_KEY_SECRET': 'unused-secret',
    'DOOMPILE_PROD_URL': 'https://notes.example.test',
    'DOOMPILE_STAGING_URL': 'https://test.example.test',
}


class ManagedStorageTests(unittest.TestCase):
    def test_namespace_is_pinned_without_keys_and_rejects_misconfiguration(self):
        target, values = managed_settings(SETTINGS, PREFIX)
        self.assertEqual(set(target), {'PREFIX', 'BUCKET', 'REGION', 'ENDPOINT'})
        self.assertEqual(app_settings(values)['DOOMPILE_APP_S3_ACCESS_KEY'], 'service-id')
        self.assertFalse(any(app_settings(None).values()))
        rotated = dict(SETTINGS, DOOMPILE_REMOTE_S3_SECRET_KEY='new-service-key')
        self.assertEqual(managed_settings(rotated, PREFIX, target)[0], target)
        for override in [
            {'DOOMPILE_REMOTE_S3_BUCKET': 'another'},
            {'DOOMPILE_REMOTE_S3_REGION': 'another'},
            {'DOOMPILE_REMOTE_S3_ACCESS_KEY': ''},
            {'DOOMPILE_REMOTE_S3_SECRET_KEY': ''},
        ]:
            with self.assertRaises(RuntimeError):
                managed_settings({**SETTINGS, **override}, PREFIX, target)
        for origin in ['http://storage.example.test', 'https://user@example.test', 'https://example.test/other']:
            with self.assertRaises(RuntimeError):
                managed_settings(dict(SETTINGS, DOOMPILE_REMOTE_S3_ENDPOINT=origin), PREFIX)
        with self.assertRaises(RuntimeError):
            managed_settings(SETTINGS, 'other', target)

    def test_transfer_is_pinned_to_the_image_and_verified_inventory(self):
        _, remote = managed_settings(SETTINGS, PREFIX)
        with tempfile.TemporaryDirectory() as temporary, patch('object_storage.subprocess.run') as run:
            root = Path(temporary)
            directory = root / 's3' / 'owner'
            directory.mkdir(parents=True)
            (directory / 'key').write_bytes(b'abc')
            run.return_value.returncode = 0
            run.return_value.stdout = '[]'
            with self.assertRaises(RuntimeError):
                transfer(SETTINGS, remote, PREFIX, 'latest')
            run.assert_not_called()
            for wrong in [[], [['owner/key', {'size': 1}]]]:
                run.return_value.stdout = json.dumps(wrong)
                with self.assertRaises(RuntimeError):
                    transfer(SETTINGS, remote, PREFIX, IMAGE, snapshot=root)
            rows = [['owner/key', {'size': 3}]]
            run.return_value.stdout = json.dumps(rows)
            self.assertEqual(transfer(SETTINGS, remote, PREFIX, IMAGE, snapshot=root), rows)
            args = run.call_args.args[0]
            self.assertIn(IMAGE, args)
            self.assertNotIn('service-secret', ' '.join(args))
            self.assertNotIn('CLOUD_RU_API_KEY_SECRET', run.call_args.kwargs['env'])
            self.assertNotIn('CLOUD_RU_API_KEY_ID', run.call_args.kwargs['env'])
            (root / 's3/managed.json').write_text(json.dumps({'objects': [
                {'bucket': 'owner', 'key': 'key', 'size': 3},
            ]}))
            self.assertEqual(transfer(SETTINGS, remote, PREFIX, IMAGE, reverse=True,
                                      evidence=rows, snapshot=root), rows)
            self.assertIn('--to-local', run.call_args.args[0])
            self.assertEqual(json.loads(run.call_args.kwargs['input']), rows)
            run.reset_mock()
            with self.assertRaises(RuntimeError):
                transfer(SETTINGS, remote, PREFIX, IMAGE, retire=True)
            manifest = root / 's3/managed.json'
            verified = json.loads(manifest.read_text())
            manifest.write_text(json.dumps({**verified, 'version': 1, 'bucket': 'different'}))
            with self.assertRaises(RuntimeError):
                transfer(SETTINGS, remote, PREFIX, IMAGE, retire=True, snapshot=root)
            run.assert_not_called()
            manifest.write_text(json.dumps({**verified, 'version': 1, 'bucket': remote['BUCKET']}))
            transfer(SETTINGS, remote, PREFIX, IMAGE, retire=True, snapshot=root)
            self.assertIn('--retire-local-copies', run.call_args.args[0])
            self.assertEqual(json.loads(run.call_args.kwargs['input']), rows)


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.runtime = Path(temporary.name)
        self.settings = dict(SETTINGS, DOOMPILE_MIGRATE_S3='1')
        self.old = dict(image_id=OLD_IMAGE, release='old')
        self.new = dict(image_id=IMAGE, release='new', s3_layout=2)
        self.snapshot = self.runtime / 'backup'
        (self.snapshot / 's3').mkdir(parents=True)
        self.marker = self.runtime / 'prod/managed-s3.json'
        self.target, self.remote = managed_settings(SETTINGS, PREFIX)
        for name, value in [('RUNTIME', self.runtime), ('instance_environment', lambda root: self.settings),
                            ('dump', lambda receipt: None)]:
            self.enterContext(patch.object(manage, name, value))
        self.backup = self.enterContext(patch.object(manage, 'backup', return_value=self.snapshot))
        self.transfer = self.enterContext(patch.object(manage, 'transfer', return_value=['checked']))
        self.compose = self.enterContext(patch.object(manage, 'compose'))
        self.run = self.enterContext(patch.object(manage, 'run', return_value=''))
        self.enterContext(patch.object(manage, 'container', return_value='previous'))
        manage.atomic(self.runtime / 'prod/release.json', self.old)

    def test_app_stops_between_passes_then_stays_on_cloud_across_new_releases(self):
        def step(*args, **kwargs):
            if 'evidence' in kwargs:
                self.run.assert_called_once_with(['docker', 'stop', '--time', '60', 'previous'], capture=True)
                self.assertEqual(kwargs['evidence'], ['checked'])
            else:
                self.run.assert_not_called()
            self.assertFalse(self.marker.exists())
            return ['checked']
        self.transfer.side_effect = step
        manage.deploy('prod', self.new)
        self.assertEqual(self.transfer.call_count, 2)
        self.compose.assert_called_once_with('prod', self.new, self.remote)
        self.assertEqual(json.loads(self.marker.read_text()), self.target)
        self.settings.pop('DOOMPILE_MIGRATE_S3')
        (self.snapshot / 's3/managed.json').write_text('{}')
        manage.deploy('prod', self.new)
        self.assertEqual(self.transfer.call_count, 2)
        self.compose.assert_called_with('prod', self.new, self.remote)
        with self.assertRaises(RuntimeError):
            manage.deploy('prod', self.old)
        self.transfer.side_effect = None
        manage.deploy('prod', self.old, rollback=True)
        self.assertTrue(self.transfer.call_args.kwargs['reverse'])
        self.assertEqual(self.transfer.call_args.args[3], IMAGE)
        self.compose.assert_called_with('prod', self.old, None)
        self.assertIsNone(json.loads(self.marker.read_text()))

    def test_staging_uses_only_local_storage_during_production_cutover(self):
        manage.deploy('staging', self.new)
        self.transfer.assert_not_called()
        self.backup.assert_not_called()
        self.compose.assert_called_once_with('staging', self.new, None)
        self.assertFalse(self.marker.exists())

    def test_public_links_do_not_redirect_staging_to_production(self):
        self.settings['DOOMPILE_SHARING_URL'] = 'https://links.example.test/'
        release = dict(self.new, image='image', minio_image='local')
        with patch.object(manage.os, 'chown'):
            prod = manage.compose_env('prod', release, self.remote)
            stage = manage.compose_env('staging', release, self.remote)
        self.assertEqual(prod['DOOMPILE_SHARING_URL'], 'https://links.example.test')
        self.assertEqual(prod['DOOMPILE_PUBLIC_URL'], self.settings['DOOMPILE_PROD_URL'])
        self.assertEqual(stage['DOOMPILE_SHARING_URL'], self.settings['DOOMPILE_STAGING_URL'])
        self.assertEqual(stage['DOOMPILE_APP_S3_SECRET_KEY'], '')
        self.assertEqual(prod['DOOMPILE_APP_S3_SECRET_KEY'], 'service-secret')

    def test_bad_snapshot_or_failed_delta_prevents_cutover(self):
        manifest = self.snapshot / 's3/managed.json'
        manifest.write_text('{}')
        with self.assertRaises(RuntimeError):
            manage.deploy('prod', self.new)
        self.transfer.assert_not_called()
        manifest.unlink()
        self.transfer.side_effect = [[], RuntimeError('failed verification')]
        with self.assertRaises(RuntimeError):
            manage.deploy('prod', self.new)
        self.run.assert_called_with(['docker', 'start', 'previous'], capture=True)
        self.compose.assert_not_called()
        self.assertFalse(self.marker.exists())
        self.assertEqual(manage.state('prod'), self.old)

    def test_rollback_copies_back_writes_even_when_candidate_already_exited(self):
        self.compose.side_effect = [RuntimeError('health'), None]
        with self.assertRaisesRegex(RuntimeError, 'health'):
            manage.deploy('prod', self.new)
        self.assertEqual(self.transfer.call_count, 3)
        self.assertTrue(self.transfer.call_args.kwargs['reverse'])
        self.assertEqual(self.compose.call_args_list, [
            call('prod', self.new, self.remote), call('prod', self.old, None)])
        self.assertIsNone(json.loads(self.marker.read_text()))
        self.assertEqual(manage.state('prod'), self.old)

    def test_retirement_requires_fresh_backup_and_same_active_healthy_app_on_cloud(self):
        release = self.enterContext(patch.object(manage, 'release', return_value=self.new))
        with self.assertRaises(RuntimeError):
            manage.retire_local_copies('new')
        manage.atomic(self.runtime / 'prod/release.json', self.new)
        manage.atomic(self.marker, self.target)
        with self.assertRaises(RuntimeError):
            manage.retire_local_copies('another-release')
        self.run.return_value = OLD_IMAGE + ' healthy'
        with self.assertRaises(RuntimeError):
            manage.retire_local_copies('new')
        self.backup.assert_not_called()
        self.run.side_effect = [IMAGE + ' healthy', json.dumps(self.target), IMAGE + ' healthy', '{}']
        with self.assertRaises(RuntimeError):
            manage.retire_local_copies('new')
        self.transfer.assert_not_called()
        self.backup.assert_called_once_with('prod')
        self.run.side_effect = [IMAGE + ' healthy', json.dumps(self.target)] * 2
        manage.retire_local_copies('new')
        release.assert_called_with('new')
        self.assertEqual(self.backup.call_count, 2)
        self.transfer.assert_called_once_with(self.settings, self.remote, PREFIX, IMAGE,
                                              snapshot=self.snapshot, retire=True)
