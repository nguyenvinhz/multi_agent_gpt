import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { identity, limitBuckets, parseAuth, parseVault, publicProfile, safeError, upsertProfile, usedPercent, type Vault } from '../src/model';

import { authFixture, tokenFixture } from './fixtures';

test('identity stays stable across access and refresh token rotations', () => {
  const first = identity(authFixture());
  const second = identity(authFixture('user1', 'workspace1', 'rotated-refresh'));
  assert.equal(first.id, second.id);
  assert.equal(first.email, 'user1@example.test');
  assert.equal(first.plan, 'plus');
});

test('two people in the same workspace are separate profiles', () => {
  assert.notEqual(identity(authFixture('alice')).id, identity(authFixture('bob')).id);
});

test('one person in different workspaces is treated as separate profiles', () => {
  assert.notEqual(identity(authFixture('alice', 'work')).id, identity(authFixture('alice', 'personal')).id);
});

test('API keys, incomplete tokens and invalid JSON are rejected', () => {
  for (const raw of ['null', '[]', '{}', '{bad}', JSON.stringify({ OPENAI_API_KEY: 'fake-api-key' }), JSON.stringify({ tokens: { account_id: 'a', access_token: 'b' } })]) {
    assert.throws(() => parseAuth(raw));
  }
});

test('a profile cannot be identified without a user claim', () => {
  const value = JSON.parse(authFixture());
  value.tokens.id_token = 'opaque'; value.tokens.access_token = 'opaque';
  assert.throws(() => identity(JSON.stringify(value)), /thiếu định danh/);
});

test('adding the same account updates tokens while keeping the chosen label', () => {
  const vault: Vault = { version: 1, profiles: [] };
  upsertProfile(vault, authFixture(), 'Công việc');
  upsertProfile(vault, authFixture('user1', 'workspace1', 'rotated'));
  assert.equal(vault.profiles.length, 1);
  assert.equal(vault.profiles[0].label, 'Công việc');
  assert.equal(parseAuth(vault.profiles[0].auth).tokens.refresh_token, 'rotated');
});

test('five accounts are accepted; a sixth is rejected without losing any account', () => {
  const vault: Vault = { version: 1, profiles: [] };
  for (let i = 0; i < 5; i++) { upsertProfile(vault, authFixture(`user${i}`)); }
  assert.throws(() => upsertProfile(vault, authFixture('sixth')), /5 tài khoản/);
  assert.equal(vault.profiles.length, 5);
  upsertProfile(vault, authFixture('user1', 'workspace1', 'new-token'));
  assert.equal(vault.profiles.length, 5);
});

test('rollback credentials follow refresh-token rotation of the previous account', () => {
  const vault: Vault = { version: 1, profiles: [], backup: authFixture() };
  upsertProfile(vault, authFixture());
  const rotated = authFixture('user1', 'workspace1', 'new-rollback-refresh');
  upsertProfile(vault, rotated);
  assert.equal(vault.backup, rotated);
  upsertProfile(vault, authFixture('another-user'));
  assert.equal(vault.backup, rotated);
});

test('corrupted, duplicated and tampered vault identities cannot overwrite stored profiles', () => {
  const vault: Vault = { version: 1, profiles: [] };
  upsertProfile(vault, authFixture());
  assert.deepEqual(parseVault(undefined), { version: 1, profiles: [] });
  assert.equal(parseVault(JSON.stringify(vault)).profiles.length, 1);
  assert.throws(() => parseVault('{broken'));
  assert.throws(() => parseVault(JSON.stringify({ ...vault, profiles: [vault.profiles[0], vault.profiles[0]] })));
  assert.throws(() => parseVault(JSON.stringify({ ...vault, profiles: [{ ...vault.profiles[0], id: 'changed' }] })));
});

test('the public webview projection contains no authentication secrets', () => {
  const vault: Vault = { version: 1, profiles: [] };
  const saved = upsertProfile(vault, authFixture());
  const view = publicProfile(saved, saved.id, { updatedAt: 100 });
  const raw = JSON.stringify(view);
  assert.equal(view.active, true);
  for (const secret of ['fake-refresh', 'id_token', 'access_token', 'refresh_token', 'eyJhbGci', '"auth"']) { assert.equal(raw.includes(secret), false); }
});

test('multiple quota buckets take precedence without duplicating the legacy bucket', () => {
  const bucket = { primary: null, secondary: null };
  assert.deepEqual(limitBuckets({ rateLimits: bucket, rateLimitsByLimitId: { codex: bucket, review: bucket, missing: null } }).map(([id]) => id), ['codex', 'review']);
  assert.equal(limitBuckets({ rateLimits: bucket }).length, 1);
  assert.deepEqual(limitBuckets(), []);
});

test('unknown usage never becomes 0%; values are clamped without inventing resets', () => {
  assert.equal(usedPercent(undefined), undefined);
  assert.equal(usedPercent({ usedPercent: NaN, windowDurationMins: null, resetsAt: null }), undefined);
  assert.equal(usedPercent({ usedPercent: 125, windowDurationMins: 300, resetsAt: null }), 100);
  assert.equal(usedPercent({ usedPercent: -1, windowDurationMins: null, resetsAt: null }), 0);
});

test('error messages redact JWT and key-shaped secrets', () => {
  const message = safeError(new Error(`Failed ${tokenFixture({ sub: 'secret' })} sk-abc123 rt_abcd123`));
  assert.equal(message.includes('eyJ'), false);
  assert.equal(message.includes('sk-abc'), false);
  assert.equal(message.includes('rt_abcd'), false);
});
