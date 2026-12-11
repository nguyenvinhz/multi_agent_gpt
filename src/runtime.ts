import { promises as fs } from 'node:fs';
import path from 'node:path';
import { atomicWrite, readOptional } from './files';
import { identity, type LimitsResponse, type ProfileUsage, type UsageResponse } from './model';
import { CodexRpc, RpcError } from './rpc';

export interface LoginCallbacks {
  openUrl: (url: string) => Promise<boolean>;
  signal: AbortSignal;
}
interface LoginResult { type: string; loginId: string; authUrl: string }
interface LoginCompleted { loginId: string | null; success: boolean; error?: string | null }

/** Temporary CODEX_HOME directories contain only this helper's managed credentials. */
export class CodexRuntime {
  private readonly running = new Set<CodexRpc>();
  constructor(
    private readonly executable: () => Promise<string>, private readonly storage: string,
    private readonly createClient: (executable: string, home: string) => CodexRpc = (executable, home) => new CodexRpc(executable, home)
  ) {}

  private async temporaryHome(): Promise<string> {
    await fs.mkdir(this.storage, { recursive: true, mode: 0o700 });
    const home = await fs.mkdtemp(path.join(this.storage, 'codex-'));
    await atomicWrite(path.join(home, 'config.toml'), 'cli_auth_credentials_store = "file"\n[analytics]\nenabled = false\n[feedback]\nenabled = false\n');
    return home;
  }

  private async client(home: string): Promise<CodexRpc> {
    const rpc = this.createClient(await this.executable(), home);
    this.running.add(rpc);
    try { await rpc.initialize(); return rpc; }
    catch (error) { await this.stop(rpc); throw error; }
  }

  private async stop(rpc: CodexRpc): Promise<void> { await rpc.dispose(); this.running.delete(rpc); }

  async login(callbacks: LoginCallbacks): Promise<string> {
    const home = await this.temporaryHome();
    let rpc: CodexRpc | undefined;
    let loginId: string | undefined;
    try {
      rpc = await this.client(home);
      // Subscribe before starting login: a cached browser session can complete immediately.
      const completed = rpc.waitFor<LoginCompleted>('account/login/completed', () => true, 180_000, callbacks.signal);
      // Attach a rejection handler immediately while login/start is still pending.
      void completed.catch(() => undefined);
      const started = await rpc.request<LoginResult>('account/login/start', { type: 'chatgpt' });
      loginId = started.loginId;
      if (callbacks.signal.aborted) { throw new Error('Đã hủy đăng nhập.'); }
      const url = new URL(started.authUrl);
      if (url.protocol !== 'https:' || url.hostname !== 'auth.openai.com') { throw new Error('Codex trả về URL đăng nhập không được hỗ trợ.'); }
      if (!await callbacks.openUrl(url.toString())) { throw new Error('Không mở được trang đăng nhập OpenAI.'); }
      const result = await completed;
      if (!result.success || result.loginId !== loginId) { throw new Error('Đăng nhập chưa hoàn tất. Hãy thử lại.'); }
      await this.stop(rpc);
      rpc = undefined;
      const auth = await readOptional(path.join(home, 'auth.json'));
      if (!auth) { throw new Error('Codex không lưu được phiên đăng nhập.'); }
      identity(auth);
      return auth;
    } finally {
      if (rpc) {
        if (loginId) { await rpc.request('account/login/cancel', { loginId }, 2_000).catch(() => undefined); }
        await this.stop(rpc);
      }
      await fs.rm(home, { recursive: true, force: true });
    }
  }

  private async queryHome(auth: string, home: string): Promise<ProfileUsage> {
    const who = identity(auth);
    let rpc: CodexRpc | undefined;
    try {
      rpc = await this.client(home);
      const account = await rpc.request<{ account: { type: string; email?: string; planType?: string } | null }>('account/read', { refreshToken: false });
      if (account.account?.type !== 'chatgpt') { throw new Error('Không tìm thấy phiên ChatGPT hợp lệ cho tài khoản này.'); }
      const limits = await rpc.request<LimitsResponse>('account/rateLimits/read');
      if (limits.accountId && limits.accountId !== who.accountId) { throw new Error('Máy chủ trả về quota của tài khoản khác. Dữ liệu đã bị bỏ qua.'); }
      let tokens: UsageResponse | undefined;
      let usageUnavailable = false;
      try { tokens = await rpc.request<UsageResponse>('account/usage/read', {}, 15_000); }
      catch (error) {
        // Older Codex versions and some plans do not expose token activity.
        if (!(error instanceof RpcError)) { throw error; }
        usageUnavailable = true;
      }
      return { limits, tokens, updatedAt: Date.now(), usageUnavailable };
    } finally {
      if (rpc) { await this.stop(rpc); }
    }
  }

  async queryManaged(auth: string, persist: (refreshed: string) => Promise<void>, activeHome?: string): Promise<ProfileUsage> {
    // Active account uses Codex's shared cache, not an independently refreshed clone.
    const home = activeHome ?? await this.temporaryHome();
    let persisted = false;
    try {
      if (!activeHome) { await atomicWrite(path.join(home, 'auth.json'), auth); }
      return await this.queryHome(auth, home);
    } finally {
      try {
        const refreshed = await readOptional(path.join(home, 'auth.json'));
        if (refreshed && identity(refreshed).id === identity(auth).id) { await persist(refreshed); }
        persisted = true;
      } finally { if (!activeHome && persisted) { await fs.rm(home, { recursive: true, force: true }); } }
    }
  }

  async dispose(): Promise<void> { await Promise.allSettled([...this.running].map(rpc => this.stop(rpc))); }
}
