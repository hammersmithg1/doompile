import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const data = mkdtempSync(path.join(tmpdir(), 'doompile-mvp-'));
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', 'apps/web', '--webpack', '--hostname', '127.0.0.1', '--port', '4191'], { stdio: 'inherit', env: { ...process.env, DOOMPILE_DATA_DIR: data, DOOMPILE_DEV_LOGIN: '1', DOOMPILE_PUBLIC_URL: 'http://127.0.0.1:4191', NEXT_TELEMETRY_DISABLED: '1', DOOMPILE_BUILD_DIR: '.next-ui' } });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { server.kill(signal); });
server.on('exit', code => { rmSync(data, { recursive: true, force: true }); process.exit(code || 0); });
