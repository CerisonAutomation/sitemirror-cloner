// Start the actual Next CLI on a free loopback port and trust only readiness
// emitted by that child, not an arbitrary HTTP listener on a guessed port.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';

export async function freeLoopbackPort() {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

export function startReadyProcess(command, args, { cwd, env, timeoutMs = 90000, output = process.stdout, errors = process.stderr } = {}) {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const done = new Promise(resolve => child.once('close', resolve));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null && child.pid) child.kill('SIGTERM');
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null && child.pid) child.kill('SIGKILL');
    }, 5000);
    try { await done; } finally { clearTimeout(timer); }
  };
  const ready = new Promise((resolve, reject) => {
    let tail = '';
    const timer = setTimeout(() => reject(new Error('Next start did not report readiness before timeout')), timeoutMs);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Next start exited before readiness: ${code ?? signal}`));
    });
    child.stdout.on('data', chunk => {
      output?.write(chunk);
      tail = (tail + chunk.toString()).slice(-1024);
      // The child's own readiness message is emitted after Next has bound.
      if (/\bReady in\b/i.test(tail)) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on('data', chunk => errors?.write(chunk));
  });
  return { child, ready, stop };
}

export async function startNextPreview(appDir) {
  const port = await freeLoopbackPort();
  const processInfo = startReadyProcess(
    process.execPath,
    [path.resolve(appDir, 'node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-H', '127.0.0.1', '-p', String(port)],
    { cwd: appDir, env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } }
  );
  try {
    await processInfo.ready;
    if (processInfo.child.exitCode !== null || processInfo.child.signalCode !== null) throw new Error('Next start exited after readiness');
    return { baseUrl: `http://127.0.0.1:${port}`, ...processInfo };
  } catch (error) {
    await processInfo.stop();
    throw error;
  }
}
