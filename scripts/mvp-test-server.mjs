// Hosted UI tests always use the production build. The optional local focus
// mode shares this disposable loopback fixture but starts Next in dev mode.
const focus = process.argv.includes('--focus');
if (focus && process.env.CI) throw new Error('The CI suite must use the production server.');
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer, request as upstreamRequest } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const data = mkdtempSync(path.join(tmpdir(), 'doompile-mvp-'));
const env = {
  ...process.env,
  NODE_ENV: focus ? 'development' : 'production',
  DOOMPILE_DATA_DIR: data,
  DOOMPILE_DEV_LOGIN: '0',
  DOOMPILE_PUBLIC_URL: 'http://127.0.0.1:4191',
  NEXT_TELEMETRY_DISABLED: '1',
  DOOMPILE_BUILD_DIR: focus ? '.next-editor-tests' : '.next-ui-build',
  ...(focus ? { DOOMPILE_EDITOR_TEST: '1' } : {}),
};
let child;
let proxy;
let fixture;
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  proxy?.closeAllConnections();
  proxy?.close();
  if (child?.pid) {
    child.kill('SIGTERM');
  }
  fixture?.close();
  rmSync(data, { recursive: true, force: true });
  process.exitCode = code;
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => stop());
process.on('exit', () => { child?.kill('SIGTERM'); rmSync(data, { recursive: true, force: true }); });

function launch(command, args) {
  child = spawn(command, args, { stdio: 'inherit', env });
  child.on('error', error => { console.error(error.message); stop(1); });
  return child;
}
async function build() {
  const builder = launch('npm', ['run', focus ? 'editor:build' : 'build']);
  const code = await new Promise(resolve => builder.once('exit', resolve));
  if (stopping) return false;
  if (code !== 0) throw new Error('UI build failed.');
  return true;
}

try {
  if (!(await build())) process.exit();
  const module = await import('../apps/web/lib/server/identity.ts');
  const { IdentityStore } = module.default || module;
  fixture = new IdentityStore(data);
  const next = launch(process.execPath, ['node_modules/next/dist/bin/next', focus ? 'dev' : 'start', 'apps/web', '--hostname', '127.0.0.1', '--port', '4192']);
  next.once('exit', code => { if (!stopping) stop(code || 1); });
  const deadline = Date.now() + 60000;
  for (;;) {
    if (stopping) break;
    try {
      const ready = await fetch('http://127.0.0.1:4192/api/health', { signal: AbortSignal.timeout(1000) });
      if (ready.ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error('UI server did not start.');
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!stopping) {
    const development = await fetch('http://127.0.0.1:4192/api/auth/development', { method: 'POST' });
    if (development.status !== 404) throw new Error('Application unexpectedly enables development sign-in.');
    proxy = createServer((request, response) => {
      const url = new URL(request.url || '/', 'http://127.0.0.1:4191');
      const pathname = url.pathname;
      if (request.method === 'POST' && pathname === '/api/auth/development') {
        request.resume();
        const fixtures = url.searchParams.getAll('fixture');
        if (fixtures.length > 1 || fixtures.length === 1 && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(fixtures[0])) {
          response.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          response.end(JSON.stringify({ error: 'Invalid fixture UUID.' }));
          return;
        }
        const subject = `mvp-ui-fixture-${fixtures[0]?.toLowerCase() ?? randomUUID()}`;
        const user = fixture.login({ provider: 'development', subject, email: 'fixture@localhost', emailVerified: false, name: 'Тестовый аккаунт' });
        const { token } = fixture.issue(user.id, 'web');
        response.writeHead(303, { Location: '/', 'Set-Cookie': `doompile_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`, 'Cache-Control': 'no-store' });
        response.end();
        return;
      }
      const upstream = upstreamRequest({ hostname: '127.0.0.1', port: 4192, path: request.url, method: request.method, headers: request.headers }, incoming => {
        response.writeHead(incoming.statusCode || 502, incoming.headers);
        incoming.pipe(response);
      });
      upstream.on('error', () => { if (!response.headersSent) response.writeHead(503); response.end(); });
      request.on('aborted', () => upstream.destroy());
      request.pipe(upstream);
    });
    // Turbopack waits for its hot-reload socket before hydrating the page.
    if (focus) proxy.on('upgrade', (request, socket, head) => {
      if (!request.url?.startsWith('/_next/') || request.headers.upgrade?.toLowerCase() !== 'websocket') {
        socket.destroy();
        return;
      }
      const upstream = upstreamRequest({ hostname: '127.0.0.1', port: 4192, path: request.url, method: 'GET', headers: request.headers });
      upstream.on('upgrade', (incoming, peer, data) => {
        socket.write(['HTTP/1.1 101 Switching Protocols', ...Object.entries(incoming.headers)
          .map(([name,value]) => name + ': ' + value), '', ''].join('\r\n'));
        if (head.length) peer.write(head);
        if (data.length) socket.write(data);
        socket.on('error', () => peer.destroy());
        peer.on('error', () => socket.destroy());
        peer.pipe(socket).pipe(peer);
      });
      upstream.on('response', response => { response.resume(); socket.destroy(); });
      upstream.on('error', () => socket.destroy());
      upstream.end();
    });
    proxy.listen(4191, '127.0.0.1');
    proxy.on('error', error => { console.error(error.message); stop(1); });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'UI fixture failed.');
  stop(1);
}
