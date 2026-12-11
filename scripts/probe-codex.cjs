// Offline smoke test: only an empty temporary CODEX_HOME is used. No real auth is read.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { CodexRpc, RpcError } = require('../dist/src/rpc');
async function findBinary() {
  if (process.argv[2]) return process.argv[2];
  const root = path.join(os.homedir(), '.vscode', 'extensions');
  const extensions = (await fs.readdir(root)).filter(name => name.startsWith('openai.chatgpt-')).sort().reverse();
  const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
  const architecture = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  for (const extension of extensions) {
    const file = path.join(root, extension, 'bin', `${platform}-${architecture}`, process.platform === 'win32' ? 'codex.exe' : 'codex');
    try { await fs.access(file); return file; } catch {}
  }
  throw new Error('Pass the absolute Codex binary path as the first argument.');
}
(async () => {
  const directory = path.resolve('.tmp');
  await fs.mkdir(directory, { recursive: true });
  const home = await fs.mkdtemp(path.join(directory, 'protocol-smoke-'));
  let rpc;
  try {
    await fs.writeFile(path.join(home, 'config.toml'), 'cli_auth_credentials_store = "file"\n[analytics]\nenabled = false\n');
    rpc = new CodexRpc(await findBinary(), home);
    await rpc.initialize();
    const account = await rpc.request('account/read', { refreshToken: false });
    assert.equal(account.account, null);
    await assert.rejects(rpc.request('account/rateLimits/read'), error => error instanceof RpcError);
    console.log('PASS: Real Codex initialize, account/read and unauthenticated quota handling. No live credentials used.');
  } finally { if (rpc) await rpc.dispose(); await fs.rm(home, { recursive: true, force: true }); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
