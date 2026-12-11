const fs = require('node:fs');
const path = require('node:path');
const lines = require('node:readline').createInterface({ input: process.stdin });
const mode = process.argv[2] || 'normal';
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
lines.on('line', line => {
  const message = JSON.parse(line);
  const { id, method } = message;
  if (!method) { if (id === 999) send({ method: 'test/serverReply', params: message }); return; }
  if (id === undefined) return;
  if (method === 'test/hang') return;
  if (method === 'test/exit') { process.exit(9); return; }
  if (method === 'test/serverRequest') {
    send({ id: 999, method: 'item/commandExecution/requestApproval', params: {} });
    send({ id, result: {} }); return;
  }
  if (method === 'test/error') {
    send({ id, error: { code: -32000, message: 'Unauthorized eyJhbGciOiJub25lIn0.c2VjcmV0.secret' } }); return;
  }
  if (method === 'test/echo') { setTimeout(() => send({ id, result: message.params }), message.params.delay || 0); return; }
  if (method === 'initialize') { send({ id, result: { userAgent: 'fake-codex' } }); return; }
  if (method === 'account/read') { send({ id, result: { account: { type: 'chatgpt', email: 'user1@example.test', planType: 'plus' } } }); return; }
  if (method === 'account/rateLimits/read') {
    const file = path.join(process.env.CODEX_HOME, 'auth.json');
    const auth = JSON.parse(fs.readFileSync(file, 'utf8'));
    auth.tokens.refresh_token = 'rotated-by-fake-codex';
    fs.writeFileSync(file, JSON.stringify(auth));
    if (mode === 'quota-error') { send({ id, error: { code: -32000, message: '401 expired token' } }); return; }
    send({ id, result: {
      accountId: mode === 'wrong-account' ? 'other-workspace' : auth.tokens.account_id,
      rateLimits: { limitId: 'codex', primary: { usedPercent: 28, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: null }
    } }); return;
  }
  if (method === 'account/usage/read') {
    if (mode === 'old-server') { send({ id, error: { code: -32601, message: 'Method not found' } }); return; }
    send({ id, result: { summary: { lifetimeTokens: 12345, peakDailyTokens: 999 }, dailyUsageBuckets: null } }); return;
  }
  send({ id, error: { code: -32601, message: 'Method not found' } });
});
lines.on('close', () => process.exit(0));
