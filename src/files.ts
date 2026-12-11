import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse } from '@iarna/toml';
import { identity } from './model';

export async function readOptional(file: string): Promise<string | undefined> {
  try { return await fs.readFile(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; } throw error; }
}

export async function atomicWrite(file: string, contents: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, contents, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
}

export async function requireFileBackend(home: string, targetAuth?: string): Promise<void> {
  let config: ReturnType<typeof parse>;
  try { config = parse(await readOptional(path.join(home, 'config.toml')) ?? ''); }
  catch { throw new Error('Không đọc được config.toml của Codex. Hãy kiểm tra cú pháp TOML và quyền truy cập.'); }
  if (typeof config.profile === 'string' && config.profiles && typeof config.profiles === 'object' && !Array.isArray(config.profiles)) {
    const selected = (config.profiles as Record<string, unknown>)[config.profile];
    if (selected && typeof selected === 'object' && !Array.isArray(selected)) { config = { ...config, ...selected }; }
  }
  const backend = config.cli_auth_credentials_store;
  if (backend !== undefined && backend !== 'file') {
    throw new Error('Chuyển tài khoản cần cli_auth_credentials_store = "file" trong config.toml của Codex. Kho keyring/auto/ephemeral chưa được hỗ trợ.');
  }
  if (config.forced_login_method === 'api') { throw new Error('Cấu hình Codex đang bắt buộc đăng nhập bằng API key.'); }
  if (config.model_provider && config.model_provider !== 'openai') { throw new Error('Bản này chỉ theo dõi quota Codex với provider OpenAI mặc định.'); }
  if (targetAuth && typeof config.forced_chatgpt_workspace_id === 'string' && identity(targetAuth).accountId !== config.forced_chatgpt_workspace_id) {
    throw new Error('Tài khoản này không thuộc workspace mà cấu hình Codex cho phép.');
  }
}

/** Serializes credential changes across extension-host windows. Never steal a live lock. */
export async function withFileLock<T>(directory: string, action: () => Promise<T>): Promise<T> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const lockPath = path.join(directory, 'accounts.lock');
  const lock = await fs.open(lockPath, 'wx', 0o600).catch(async error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { throw error; }
    const owner = await readOptional(lockPath);
    let pid: number | undefined;
    try { pid = JSON.parse(owner ?? '{}').pid; } catch { /* An incomplete live lock must not be stolen. */ }
    if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
      let dead = false;
      try { process.kill(pid, 0); } catch (checkError) { dead = (checkError as NodeJS.ErrnoException).code === 'ESRCH'; }
      if (dead) { await fs.rm(lockPath, { force: true }); return fs.open(lockPath, 'wx', 0o600); }
    }
    throw new Error('Một cửa sổ VS Code khác đang cập nhật tài khoản. Hãy thử lại sau vài giây.');
  });
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid }));
    return await action();
  } finally {
    await lock.close();
    await fs.rm(lockPath, { force: true });
  }
}
