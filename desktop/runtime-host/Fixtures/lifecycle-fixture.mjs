// Inert protocol fixture. It performs no network, filesystem, or application work.
let input = Buffer.alloc(0);
const max = 4096;
const expected = process.env.DPM_FIXTURE_GENERATION;
const instanceId = process.env.DPM_FIXTURE_INSTANCE_ID;
let phase = 0;

function send(value) {
  const payload = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(payload.length);
  process.stdout.write(Buffer.concat([header, payload]));
}

function fail() { process.exitCode = 71; process.stdin.destroy(); }
process.stdin.on('data', chunk => {
  input = Buffer.concat([input, chunk]);
  while (input.length >= 4) {
    const size = input.readUInt32BE(0);
    if (size < 1 || size > max) return fail();
    if (input.length < size + 4) return;
    let frame;
    try { frame = JSON.parse(input.subarray(4, size + 4).toString('utf8')); } catch { return fail(); }
    input = input.subarray(size + 4);
    if (phase === 0) {
      if (!exact(frame, ['type', 'generation', 'instanceId', 'sequence']) || frame.type !== 'hello' || frame.sequence !== 1 || frame.generation !== expected || frame.instanceId !== instanceId) return fail();
      phase = 1;
    } else {
      if (!exact(frame, ['type', 'generation', 'instanceId', 'sequence']) || frame.type !== 'shutdown' || frame.sequence !== 2 || frame.generation !== expected || frame.instanceId !== instanceId) return fail();
      phase = 2;
      const stderrBytes = Math.min(Number(process.env.DPM_FIXTURE_STDERR_BYTES ?? 0) || 0, 262144);
      const acknowledge = () => {
        if (process.env.DPM_FIXTURE_TRUNCATE_ACK === '1') {
          process.stdout.write(Buffer.from([0, 0, 0, 10, 0x7b, 0x7d]));
          process.stdout.end(() => process.exit(0));
          return;
        }
        send({ type: 'shutdown_ack', generation: expected, instanceId, sequence: 1, result: 'FIXTURE_CLEAN_SHUTDOWN' });
        process.stdin.pause();
        if (process.env.DPM_FIXTURE_EXIT_NONZERO === '1') { process.stdout.end(() => process.exit(73)); return; }
        if (process.env.DPM_FIXTURE_HANG_AFTER_ACK === '1') { setInterval(() => {}, 1000); return; }
        process.stdout.end(() => process.exit(0));
      };
      if (stderrBytes) process.stderr.write(Buffer.alloc(stderrBytes, 120), acknowledge);
      else acknowledge();
      return;
    }
  }
});
process.stdin.on('end', () => { if (phase !== 2) process.exitCode = 72; });

function exact(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
