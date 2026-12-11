import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { CodexRuntime } from '../src/runtime';
import { CodexRpc } from '../src/rpc';
import { parseAuth } from '../src/model';
import { authFixture } from './fixtures';

async function runtime(mode: string, action: (runtime: CodexRuntime, directory: string) => Promise<void>): Promise<void> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-runtime-test-'));
  const fixture = path.resolve('test/fixtures/fake-codex.cjs');
  const runtime = new CodexRuntime(async () => process.execPath, directory, (executable, home) => new CodexRpc(executable, home, [fixture, mode]));
  try { await action(runtime, directory); } finally { await runtime.dispose(); await fs.rm(directory, { recursive: true, force: true }); }
}

test('quota query saves rotated credentials before deleting the temporary CODEX_HOME', () => runtime('normal', async (runtime, directory) => {
  let saved = '';
  const usage = await runtime.queryManaged(authFixture(), async auth => { saved = auth; });
  assert.equal(usage.limits?.rateLimits?.primary?.usedPercent, 28);
  assert.equal(usage.tokens?.summary.lifetimeTokens, 12345);
  assert.equal(parseAuth(saved).tokens.refresh_token, 'rotated-by-fake-codex');
  assert.deepEqual(await fs.readdir(directory), []);
}));

test('a failed quota request still saves a rotated refresh token', () => runtime('quota-error', async (runtime, directory) => {
  let saved = '';
  await assert.rejects(runtime.queryManaged(authFixture(), async auth => { saved = auth; }), /hết hạn/);
  assert.equal(parseAuth(saved).tokens.refresh_token, 'rotated-by-fake-codex');
  assert.deepEqual(await fs.readdir(directory), []);
}));

test('old servers can report quota even without a token usage endpoint', () => runtime('old-server', async runtime => {
  const usage = await runtime.queryManaged(authFixture(), async () => undefined);
  assert.equal(usage.usageUnavailable, true);
  assert.equal(usage.limits?.rateLimits?.primary?.usedPercent, 28);
  assert.equal(usage.tokens, undefined);
}));

test('quota from a different workspace is discarded', () => runtime('wrong-account', async runtime => {
  await assert.rejects(runtime.queryManaged(authFixture(), async () => undefined), /tài khoản khác/);
}));

test('if encrypted storage fails, the only rotated credential copy is retained for recovery', () => runtime('normal', async (runtime, directory) => {
  await assert.rejects(runtime.queryManaged(authFixture(), async () => { throw new Error('Secret storage unavailable'); }), /Secret storage/);
  const homes = await fs.readdir(directory);
  assert.equal(homes.length, 1);
  const saved = await fs.readFile(path.join(directory, homes[0], 'auth.json'), 'utf8');
  assert.equal(parseAuth(saved).tokens.refresh_token, 'rotated-by-fake-codex');
}));
