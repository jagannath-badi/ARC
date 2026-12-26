import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

export async function until(check, label, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(40);
  }
  throw new Error('Timed out waiting for ' + label);
}

export async function openWorkbench(t, options = {}) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const server = await preview({ root, ...options, preview: { host: '127.0.0.1', port: 0, strictPort: false } });
  const { port: httpPort } = server.httpServer.address();
  const origin = `http://127.0.0.1:${httpPort}`;

  const profile = await mkdtemp(join(tmpdir(), 'arc-reliability-edge-'));
  const executable =
    process.env.ARC_BROWSER_PATH ||
    process.env.ARC_EDGE_PATH ||
    join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe');

  const edge = spawn(executable, [
    '--headless=new', '--disable-gpu', '--disable-software-rasterizer', '--no-sandbox', '--no-first-run',
    '--disable-background-networking', '--disable-sync', '--disable-extensions', '--disable-features=msSmartScreenProtection',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  let socket;
  t.after(async () => {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ id: -1, method: 'Browser.close' }));
      await Promise.race([new Promise(resolve => edge.once('exit', resolve)), delay(1000)]);
    }
    socket?.close();
    if (edge.exitCode === null) edge.kill();
    server.httpServer.closeAllConnections();
    await server.close();
  });

  const cdpPort = await until(async () => {
    const descriptor = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    return Number(descriptor.split('\n')[0]);
  }, 'Edge DevToolsActivePort');

  const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
  socket = new WebSocket(pages.find((p) => p.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  let seq = 0;
  const pending = new Map();
  const exceptions = [];
  const requests = [];
  socket.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.method === 'Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails.text);
    if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (msg) => (msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)));
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async (expr) => {
    const res = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    return res.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  return { origin, run, send, exceptions, requests };
}
