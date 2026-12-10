import test from 'node:test';
import assert from 'node:assert/strict';
import { executeNative } from '../src/executor/native-execution.js';
import { trackNativeRequest, receiptsProveSynchronousReturn } from '../src/executor/native-receipts.js';
import { buildWrappedJsx } from '../src/executor/local-transport.js';
import { withProductDocument } from '../src/mcp/product-document.js';

test('product proof requires transport exit independently of a valid Core envelope', async () => {
  const run = (exit: number) => trackNativeRequest('fixture', () => executeNative(async d => ({
    command: process.execPath, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(d.directory)}+'/result.final',JSON.stringify({version:1,callId:${JSON.stringify(d.callId)},dispatchId:${JSON.stringify(d.dispatchId)},type:'returned',payload:{success:true},final:true}));process.exitCode=${exit}`],
  }), 1000));
  const good = await run(0);
  assert.equal(good.value.envelope?.type, 'returned');
  assert.equal(receiptsProveSynchronousReturn('fixture',good.receipts,1),true);
  const abnormal = await run(1);
  assert.equal(abnormal.value.envelope?.type,'returned');
  assert.equal(receiptsProveSynchronousReturn('fixture',abnormal.receipts,1),false);
});

test('product assertion precedes local bridge operation in the same JSX body', async () => {
  const script = await withProductDocument({workPath:'/fixture/only.ai'}, async () => buildWrappedJsx('return "BUSINESS_SENTINEL";', '/fixture/result'));
  assert.ok(script.includes('PRODUCT_ACTIVE_DOCUMENT_CHANGED'));
  assert.ok(script.indexOf('PRODUCT_ACTIVE_DOCUMENT_CHANGED') < script.indexOf('BUSINESS_SENTINEL'));
});
