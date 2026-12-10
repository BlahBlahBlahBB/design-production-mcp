import { stdin, stdout, stderr } from 'node:process';

const schemaVersion = 1;
const instanceId = process.env.DPM_FIXTURE_INSTANCE_ID;
const generation = Number(process.env.DPM_FIXTURE_GENERATION);
if (!instanceId || !Number.isSafeInteger(generation) || generation < 1) process.exit(64);
let childSequence = 0;
let hostSequence = 0;
let buffer = Buffer.alloc(0);

function frame(type, requestId) {
  const body = Buffer.from(JSON.stringify({ schemaVersion, instanceId, generation,
    sequence: ++childSequence, type, ...(requestId ? { requestId } : {}) }));
  const header = Buffer.alloc(4); header.writeUInt32BE(body.length); stdout.write(Buffer.concat([header, body]));
}
function fail(detail) { stderr.write(`fixture protocol error: ${detail}\n`); process.exit(65); }
function consume() {
  while (buffer.length >= 4) {
    const length = buffer.readUInt32BE(0);
    if (!length || length > 4096) return fail('frame length');
    if (buffer.length < length + 4) return;
    let message;
    try { message = JSON.parse(buffer.subarray(4, length + 4).toString('utf8')); }
    catch { return fail('json'); }
    buffer = buffer.subarray(length + 4);
    if (Object.keys(message).some(k => !['schemaVersion', 'instanceId', 'generation', 'sequence', 'type', 'requestId'].includes(k)) ||
        message.schemaVersion !== schemaVersion || message.instanceId !== instanceId || message.generation !== generation ||
        message.sequence !== ++hostSequence) return fail('envelope');
    if (message.type !== 'shutdown' || typeof message.requestId !== 'string' || !message.requestId) return fail('shutdown');
    if (process.env.DPM_FIXTURE_DELAY_COMPLETE === '1') setTimeout(() => frame('shutdown_complete', message.requestId), 100);
    else frame('shutdown_complete', message.requestId);
    if (process.env.DPM_FIXTURE_HANG_AFTER_COMPLETE !== '1') setImmediate(() => process.exit(0));
    else setInterval(() => {}, 1000);
  }
}

stdin.on('data', chunk => { buffer = Buffer.concat([buffer, chunk]); consume(); });
stdin.on('end', () => { if (buffer.length) fail('incomplete stdin EOF'); });
if (process.env.DPM_FIXTURE_STALL_BEFORE_READY === '1') {
  frame('hello');
  setInterval(() => {}, 1000);
} else if (process.env.DPM_FIXTURE_STDERR_BYTES) {
  const bytes = Math.min(262144, Math.max(0, Number(process.env.DPM_FIXTURE_STDERR_BYTES) || 0));
  stderr.write(Buffer.alloc(bytes, 120), () => { frame('hello'); frame('ready'); });
} else { frame('hello'); frame('ready'); if (process.env.DPM_FIXTURE_EXIT_AFTER_READY === '1') setTimeout(() => process.exit(73), 100); }
