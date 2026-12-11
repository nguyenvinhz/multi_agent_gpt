import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite, readOptional, requireFileBackend, withFileLock } from '../src/files';
import { authFixture } from './fixtures';

async function temporary(action: (directory: string) => Promise<void>): Promise<void> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-accounts-test-'));
  try { await action(directory); } finally { await fs.rm(directory, { recursive: true, force: true }); }
}

test('credential replacement is complete and leaves no temporary files', () => temporary(async directory => {
  const file = path.join(directory, 'auth.json');
  await atomicWrite(file, authFixture());
  const changed = authFixture('other');
  await atomicWrite(file, changed);
  assert.equal(await fs.readFile(file, 'utf8'), changed);
  assert.deepEqual(await fs.readdir(directory), ['auth.json']);
}));

test('file storage is accepted and keyring, auto and ephemeral are rejected', () => temporary(async directory => {
  await requireFileBackend(directory);
  for (const backend of ['file', 'keyring', 'auto', 'ephemeral']) {
    await atomicWrite(path.join(directory, 'config.toml'), `cli_auth_credentials_store = "${backend}"\n`);
    if (backend === 'file') { await requireFileBackend(directory); }
    else { await assert.rejects(requireFileBackend(directory), /file/); }
  }
}));

test('workspace constraints and forced API authentication are respected', () => temporary(async directory => {
  const config = path.join(directory, 'config.toml');
  await atomicWrite(config, 'forced_chatgpt_workspace_id = "allowed"\n');
  await assert.rejects(requireFileBackend(directory, authFixture()), /workspace/);
  await requireFileBackend(directory, authFixture('user1', 'allowed'));
  await atomicWrite(config, 'forced_login_method = "api"\n');
  await assert.rejects(requireFileBackend(directory), /API key/);
}));

test('TOML sections and comments do not get mistaken for root credential settings', () => temporary(async directory => {
  await atomicWrite(path.join(directory, 'config.toml'), '# cli_auth_credentials_store = "keyring"\n[profiles.example]\ncli_auth_credentials_store = "keyring"\n');
  await requireFileBackend(directory);
}));

test('the selected Codex configuration profile cannot silently override file storage', () => temporary(async directory => {
  await atomicWrite(path.join(directory, 'config.toml'), 'profile = "work"\ncli_auth_credentials_store = "file"\n[profiles.work]\ncli_auth_credentials_store = "keyring"\n');
  await assert.rejects(requireFileBackend(directory), /file/);
}));

test('TOML parser errors do not disclose source configuration', () => temporary(async directory => {
  await atomicWrite(path.join(directory, 'config.toml'), 'experimental_bearer_token = "opaque-private-value\n');
  await assert.rejects(requireFileBackend(directory), error => {
    assert.equal((error as Error).message.includes('opaque-private-value'), false);
    return true;
  });
}));

test('concurrent windows cannot replace credentials while another operation holds a lock', () => temporary(async directory => {
  let release!: () => void;
  let acquired!: () => void;
  const active = new Promise<void>(resolve => { acquired = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const first = withFileLock(directory, async () => { acquired(); await hold; });
  await active;
  await assert.rejects(withFileLock(directory, async () => undefined), /cửa sổ VS Code khác/);
  release(); await first;
  await withFileLock(directory, async () => undefined);
  assert.equal(await readOptional(path.join(directory, 'accounts.lock')), undefined);
}));

test('a failed operation releases its lock so the next operation can proceed', () => temporary(async directory => {
  await assert.rejects(withFileLock(directory, async () => { throw new Error('expected failure'); }));
  await withFileLock(directory, async () => undefined);
}));
