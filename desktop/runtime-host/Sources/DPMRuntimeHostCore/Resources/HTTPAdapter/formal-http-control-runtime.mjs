import { stdin, stdout, stderr, env } from 'node:process';
import { pathToFileURL } from 'node:url';

const schemaVersion = 1;
const instanceId = env.DPM_FIXTURE_INSTANCE_ID;
const generation = Number(env.DPM_FIXTURE_GENERATION);
const port = Number(env.DPM_MCP_HTTP_PORT);
const token = env.DPM_MCP_ACCESS_TOKEN;
const entrypoint = env.DPM_HTTP_MCP_ENTRYPOINT;
const stateRoot = env.DPM_RUNTIME_STATE_ROOT;
const runID = env.DPM_RUNTIME_RUN_ID;
if (!instanceId || !Number.isSafeInteger(generation) || generation < 1
  || !Number.isInteger(port) || port < 1 || port > 65535
  || typeof token !== 'string' || Buffer.byteLength(token) < 32
  || typeof entrypoint !== 'string' || !entrypoint.startsWith('/')
  || typeof stateRoot !== 'string' || !stateRoot.startsWith('/')
  || typeof runID !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(runID)) process.exit(64);

let childSequence = 0;
let hostSequence = 0;
let buffer = Buffer.alloc(0);
let server;
let drainRuntime;
let stopping = false;

function frame(type, requestId) {
  const body = Buffer.from(JSON.stringify({ schemaVersion, instanceId, generation,
    sequence: ++childSequence, type, ...(requestId ? { requestId } : {}) }));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  stdout.write(Buffer.concat([header, body]));
}

async function stop(requestId) {
  if (stopping) return;
  stopping = true;
  try {
    await server?.close();
    await drainRuntime?.();
    frame('shutdown_complete', requestId);
    setImmediate(() => process.exit(0));
  } catch {
    stderr.write('DPM_HTTP_SHUTDOWN_FAILED\n');
    process.exitCode = 70;
  }
}

function fail(code) {
  if (stopping) return;
  stopping = true;
  stderr.write(`${code}\n`);
  process.exitCode = 65;
  void Promise.resolve(server?.close()).catch(() => {}).finally(() => setImmediate(() => process.exit(65)));
}

function consume() {
  while (buffer.length >= 4) {
    const length = buffer.readUInt32BE(0);
    if (!length || length > 4096) return fail('DPM_HTTP_CONTROL_FRAME_INVALID');
    if (buffer.length < length + 4) return;
    let message;
    try { message = JSON.parse(buffer.subarray(4, length + 4).toString('utf8')); }
    catch { return fail('DPM_HTTP_CONTROL_FRAME_INVALID'); }
    buffer = buffer.subarray(length + 4);
    if (Object.keys(message).some((key) => !['schemaVersion', 'instanceId', 'generation', 'sequence', 'type', 'requestId'].includes(key))
      || message.schemaVersion !== schemaVersion || message.instanceId !== instanceId
      || message.generation !== generation || message.sequence !== ++hostSequence
      || message.type !== 'shutdown' || typeof message.requestId !== 'string' || !message.requestId) {
      return fail('DPM_HTTP_CONTROL_FRAME_INVALID');
    }
    void stop(message.requestId);
  }
}

stdin.on('data', (chunk) => { buffer = Buffer.concat([buffer, chunk]); consume(); });
stdin.on('end', () => {
  if (buffer.length || !stopping) fail('DPM_HTTP_CONTROL_CHANNEL_CLOSED');
});

try {
  const runtime = await import(pathToFileURL(entrypoint).href);
  const { startHttpMcpServer } = runtime;
  drainRuntime = runtime.drainRuntime;
  if (typeof drainRuntime !== 'function') throw new Error('DPM_RUNTIME_LIFECYCLE_MISSING');
  server = await startHttpMcpServer({ host: '127.0.0.1', port, accessToken: token, stateRoot, runID });
  frame('hello');
  frame('ready');
} catch (error) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  const message = error instanceof Error ? error.message : String(error);
  const safeMessage = message.replaceAll(token, '[REDACTED]').replace(/[\r\n\t]/g, ' ').slice(0, 512);
  stderr.write(`${code === 'EADDRINUSE' ? 'DPM_HTTP_EADDRINUSE' : 'DPM_HTTP_START_FAILED'} code=${String(code ?? 'UNKNOWN').slice(0, 64)} message=${safeMessage}\n`);
  setImmediate(() => process.exit(70));
}
