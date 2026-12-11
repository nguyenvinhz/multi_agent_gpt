import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import path from 'node:path';
import { CodexRpc, RpcError } from '../src/rpc';

const fixture = path.resolve('test/fixtures/fake-codex.cjs');
async function client(action: (rpc: CodexRpc) => Promise<void>): Promise<void> {
  const rpc = new CodexRpc(process.execPath, process.cwd(), [fixture]);
  try { await rpc.initialize(); await action(rpc); } finally { await rpc.dispose(); }
}

test('RPC matches out-of-order responses to the correct account requests', () => client(async rpc => {
  const values = await Promise.all([
    rpc.request<{ value: string }>('test/echo', { value: 'slow', delay: 40 }),
    rpc.request<{ value: string }>('test/echo', { value: 'fast', delay: 1 })
  ]);
  assert.deepEqual(values.map(value => value.value), ['slow', 'fast']);
}));

test('RPC errors keep codes but never expose backend credentials', () => client(async rpc => {
  await assert.rejects(rpc.request('test/error'), error => {
    assert.ok(error instanceof RpcError);
    assert.equal(error.code, -32000);
    assert.equal(error.message.includes('eyJ'), false);
    return true;
  });
}));

test('RPC deadlines reject a hung request without breaking subsequent requests', () => client(async rpc => {
  await assert.rejects(rpc.request('test/hang', {}, 20), /không phản hồi/);
  assert.equal((await rpc.request<{ value: number }>('test/echo', { value: 7 })).value, 7);
}));

test('unexpected execution approval requests receive an unsupported response', () => client(async rpc => {
  const reply = rpc.waitFor<{ error: { code: number } }>('test/serverReply', () => true, 1000);
  await rpc.request('test/serverRequest');
  assert.equal((await reply).error.code, -32601);
}));

test('cancelling login notification waits removes the pending waiter', () => client(async rpc => {
  const abort = new AbortController();
  const pending = rpc.waitFor('account/login/completed', () => true, 1000, abort.signal);
  abort.abort();
  await assert.rejects(pending, /hủy/);
}));

test('an exited app-server rejects all outstanding requests promptly', () => client(async rpc => {
  await assert.rejects(rpc.request('test/exit'), /đã dừng/);
}));
