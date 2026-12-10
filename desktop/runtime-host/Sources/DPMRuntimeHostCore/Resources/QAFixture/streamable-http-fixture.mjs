import { stdin, stdout, stderr, env } from 'node:process';
import http from 'node:http';
import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = env.DPM_QA_MCP_NODE_MODULES;
if (!root || !path.isAbsolute(root)) process.exit(64);
const sdk = pathToFileURL(path.join(root, '@modelcontextprotocol/sdk/dist/esm/server/mcp.js')).href;
const transportSDK = pathToFileURL(path.join(root, '@modelcontextprotocol/sdk/dist/esm/server/streamableHttp.js')).href;
const [{ McpServer }, { StreamableHTTPServerTransport }] = await Promise.all([import(sdk), import(transportSDK)]);
const token = Buffer.from(env.DPM_MCP_ACCESS_TOKEN ?? '');
const port = Number(env.DPM_MCP_HTTP_PORT);
const instanceId = env.DPM_FIXTURE_INSTANCE_ID;
const generation = Number(env.DPM_FIXTURE_GENERATION);
if (token.length < 32 || !Number.isInteger(port) || port < 1 || port > 65535 || !instanceId || generation < 1) process.exit(64);

let childSequence = 0, hostSequence = 0, buffer = Buffer.alloc(0), shuttingDown = false;
const sessions = new Map();
const ingressContext = new AsyncLocalStorage();
let simulatedUnknown = false;
function frame(type, requestId) {
  const body = Buffer.from(JSON.stringify({ schemaVersion: 1, instanceId, generation, sequence: ++childSequence,
    type, ...(requestId ? { requestId } : {}) }));
  const header = Buffer.alloc(4); header.writeUInt32BE(body.length); stdout.write(Buffer.concat([header, body]));
}
function fail(message) { stderr.write(`QA fixture control error: ${message}\n`); process.exit(65); }
function equalToken(value) {
  const candidate = Buffer.from(value ?? '');
  return candidate.length === token.length && timingSafeEqual(candidate, token);
}
function record(tool, result, ingressId, requestId) {
  const file = env.DPM_QA_INGRESS_DIAGNOSTICS;
  if (!file) return;
  const entry = {time:new Date().toISOString(), runtime:'dpm-lifecycle02-qa', instanceId:env.DPM_DIAGNOSTIC_INSTANCE_ID,
    port:String(port),pid:process.pid,event:'http_result',ingressId,requestId,tool,result,simulation:'SIMULATED',unknownStatus:simulatedUnknown?'SIMULATED_UNKNOWN':'CLEAR'};
  try { let prior=''; try {prior=fs.readFileSync(file,'utf8')} catch {};
    const line=JSON.stringify(entry)+'\n'; const lines=(prior+line).trimEnd().split('\n');
    while (Buffer.byteLength(lines.join('\n')+'\n')>128*1024) lines.shift();
    fs.writeFileSync(file,lines.join('\n')+'\n',{mode:0o600}); } catch {}
}
function makeSession() {
  const server = new McpServer({ name: 'dpm-qa-http-fixture', version: '1.0.0' });
  for (const tool of ['qa_sim_success','qa_sim_result_missing','qa_sim_probe']) {
    server.registerTool(tool, {description:'SIMULATED QA only; no Illustrator dispatch.'}, async () => {
      const ingressId=ingressContext.getStore(); if (!ingressId) throw new Error("missing simulated ingress context");
      const requestId=randomUUID();
      let result;
      if (simulatedUnknown) result='UNKNOWN_EXECUTION_BLOCKED';
      else if (tool==='qa_sim_result_missing') {simulatedUnknown=true; result='result_missing';}
      else result='COMPLETED';
      record(tool,result,ingressId,requestId);
      return {isError:result!=='COMPLETED',content:[{type:'text',text:JSON.stringify({simulation:'SIMULATED',result,ingressId,requestId,dispatchId:'NOT_OBSERVED',nativeTerminal:'UNKNOWN'})}]};
    });
  }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID });
  transport.onclose = () => sessions.delete(transport.sessionId);
  return { server, transport };
}

const httpServer = http.createServer(async (req, res) => {
  if (req.socket.localAddress !== '127.0.0.1' && req.socket.localAddress !== '::ffff:127.0.0.1') { res.writeHead(403).end(); return; }
  if (req.url !== '/mcp') { res.writeHead(404).end(); return; }
  if (!equalToken(req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : '')) {
    res.writeHead(401, { 'www-authenticate': 'Bearer' }).end(); return;
  }
  try {
    let entry;
    const sid = req.headers['mcp-session-id'];
    if (req.method === 'POST' && !sid) {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.method !== 'initialize') { res.writeHead(400).end(); return; }
      entry = makeSession();
      await entry.server.connect(entry.transport);
      await entry.transport.handleRequest(req, res, body);
      if (entry.transport.sessionId) sessions.set(entry.transport.sessionId, entry);
      return;
    }
    entry = sessions.get(sid);
    if (!entry) { res.writeHead(404).end(); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    await ingressContext.run(randomUUID(), () => entry.transport.handleRequest(req, res, body));
  } catch (error) {
    if (!res.headersSent) res.writeHead(400);
    res.end();
    if (error?.message) stderr.write('QA MCP request rejected.\n');
  }
});

function consume() {
  while (buffer.length >= 4) {
    const n = buffer.readUInt32BE(0); if (!n || n > 4096) return fail('frame length');
    if (buffer.length < n + 4) return;
    let m; try { m = JSON.parse(buffer.subarray(4, n + 4).toString('utf8')); } catch { return fail('json'); }
    buffer = buffer.subarray(n + 4);
    if (Object.keys(m).some(k => !['schemaVersion','instanceId','generation','sequence','type','requestId'].includes(k)) ||
      m.schemaVersion !== 1 || m.instanceId !== instanceId || m.generation !== generation || m.sequence !== ++hostSequence ||
      m.type !== 'shutdown' || typeof m.requestId !== 'string') return fail('envelope');
    if (shuttingDown) return fail('duplicate shutdown');
    shuttingDown = true;
    void (async () => {
      await Promise.all([...sessions.values()].map(async ({ server, transport }) => { await transport.close(); await server.close(); }));
      sessions.clear();
      httpServer.close(() => { frame('shutdown_complete', m.requestId); setImmediate(() => process.exit(0)); });
    })();
  }
}
stdin.on('data', chunk => { buffer = Buffer.concat([buffer, chunk]); consume(); });
stdin.on('end', () => { if (buffer.length) fail('incomplete stdin EOF'); });
httpServer.listen(port, '127.0.0.1', () => { frame('hello'); frame('ready'); });
