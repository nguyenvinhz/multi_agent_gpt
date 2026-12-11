import * as vscode from 'vscode';
import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { atomicWrite, readOptional, requireFileBackend, withFileLock } from './files';
import { identity, parseVault, publicProfile, safeError, upsertProfile, type DashboardState, type ProfileUsage, type Vault } from './model';
import { CodexRuntime } from './runtime';

const VAULT_KEY = 'codexAccounts.vault.v1';

export class AccountManager implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly usage = new Map<string, ProfileUsage>();
  private vault: Vault = { version: 1, profiles: [] };
  private activeId?: string;
  private busy = false;
  private pendingReload = false;
  private error?: string;
  private timer?: NodeJS.Timeout;
  private disposed = false;
  private abortLogin?: AbortController;
  private readonly runtime: CodexRuntime;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(private readonly context: vscode.ExtensionContext) {
    this.runtime = new CodexRuntime(() => this.executable(), path.join(context.globalStorageUri.fsPath, 'sessions'));
    this.subscriptions.push(context.secrets.onDidChange(event => {
      if (event.key === VAULT_KEY && !this.busy) { void this.load().catch(error => this.report(error)); }
    }));
    this.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('codexAccounts')) { this.schedule(); this.changed.fire(); }
    }));
  }

  private get config(): vscode.WorkspaceConfiguration { return vscode.workspace.getConfiguration('codexAccounts'); }
  private get home(): string {
    const configured = this.config.get<string>('codexHome')?.trim();
    if (configured && !path.isAbsolute(configured)) { throw new Error('codexHome phải là đường dẫn tuyệt đối.'); }
    const home = configured || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    if (!path.isAbsolute(home)) { throw new Error('CODEX_HOME phải là đường dẫn tuyệt đối.'); }
    return home;
  }
  private get interval(): number { return Math.max(15, Math.min(3600, this.config.get<number>('pollIntervalSeconds', 30))); }

  private async executable(): Promise<string> {
    const configured = this.config.get<string>('codexExecutable')?.trim();
    if (configured) {
      if (!path.isAbsolute(configured) || /\.(cmd|bat|ps1)$/i.test(configured)) { throw new Error('Hãy chọn đường dẫn tuyệt đối tới binary codex.exe/codex, không phải script shell.'); }
      await fs.access(configured);
      return configured;
    }
    const official = vscode.extensions.getExtension('openai.chatgpt');
    if (official) {
      const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
      const architecture = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
      const binary = process.platform === 'win32' ? 'codex.exe' : 'codex';
      const candidates = [
        path.join(official.extensionPath, 'bin', `${platform}-${architecture}`, binary),
        path.join(official.extensionPath, 'bin', `${process.arch}-${process.platform}`, binary)
      ];
      for (const candidate of candidates) { try { await fs.access(candidate); return candidate; } catch { /* Try next bundled layout. */ } }
    }
    if (process.platform !== 'win32') { return 'codex'; }
    throw new Error('Chưa tìm thấy Codex. Cài extension Codex chính thức hoặc đặt codexAccounts.codexExecutable trỏ tới codex.exe.');
  }

  async initialize(): Promise<void> { await this.load(); this.schedule(); if (this.config.get('autoRefresh', true)) { void this.refresh(); } }

  private async load(): Promise<void> {
    this.vault = parseVault(await this.context.secrets.get(VAULT_KEY));
    await this.readActive();
    this.changed.fire();
  }

  private async readActive(): Promise<string | undefined> {
    const auth = await readOptional(path.join(this.home, 'auth.json'));
    this.activeId = undefined;
    if (auth) { try { this.activeId = identity(auth).id; } catch { /* API-key or unsupported auth is not a saved ChatGPT profile. */ } }
    return auth;
  }

  private async save(vault: Vault): Promise<void> {
    await this.context.secrets.store(VAULT_KEY, JSON.stringify(vault));
    this.vault = vault;
  }

  private async operation(action: (vault: Vault) => Promise<void>): Promise<void> {
    if (this.disposed) { return; }
    if (this.busy) { throw new Error('Đang xử lý tài khoản. Vui lòng chờ thao tác hiện tại hoàn tất.'); }
    this.busy = true; this.error = undefined; this.changed.fire();
    try {
      await withFileLock(this.context.globalStorageUri.fsPath, async () => {
        const vault = parseVault(await this.context.secrets.get(VAULT_KEY));
        this.vault = vault;
        await action(vault);
      });
    } finally { this.busy = false; this.changed.fire(); }
  }

  state(): DashboardState {
    return {
      profiles: this.vault.profiles.map(profile => publicProfile(profile, this.activeId, this.usage.get(profile.id))),
      busy: this.busy, pendingReload: this.pendingReload, autoRefresh: this.config.get('autoRefresh', true),
      intervalSeconds: this.interval, error: this.error
    };
  }

  report(error: unknown): void { this.error = safeError(error); this.changed.fire(); }

  async capture(): Promise<void> {
    await this.operation(async vault => {
      await requireFileBackend(this.home);
      const auth = await this.readActive();
      if (!auth) { throw new Error('Chưa có auth.json của Codex. Dùng “Thêm tài khoản” để đăng nhập hoặc kiểm tra CODEX_HOME.'); }
      upsertProfile(vault, auth);
      await this.save(vault);
    });
    void this.refresh();
  }

  async add(): Promise<void> {
    await this.operation(async vault => {
      if (vault.profiles.length >= 5) { throw new Error('Đã đủ 5 tài khoản. Hãy xóa một tài khoản hoặc dùng “Đăng nhập lại”.'); }
      await this.login(vault);
    });
    if (this.pendingReload) { await this.reloadIfConfigured(); } else { void this.refresh(); }
  }

  async relogin(id: string): Promise<void> {
    await this.operation(async vault => {
      const profile = vault.profiles.find(item => item.id === id);
      if (!profile) { throw new Error('Không tìm thấy tài khoản.'); }
      await this.login(vault, id);
      this.usage.delete(id);
    });
    if (this.pendingReload) { await this.reloadIfConfigured(); } else { void this.refresh(); }
  }

  private async login(vault: Vault, expectedId?: string): Promise<void> {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Đăng nhập tài khoản ChatGPT cho Codex', cancellable: true }, async (_progress, cancellation) => {
      const controller = new AbortController();
      this.abortLogin = controller;
      const cancel = cancellation.onCancellationRequested(() => controller.abort());
      try {
        const auth = await this.runtime.login({ openUrl: url => Promise.resolve(vscode.env.openExternal(vscode.Uri.parse(url))), signal: controller.signal });
        if (expectedId && identity(auth).id !== expectedId) { throw new Error('Bạn đã đăng nhập tài khoản hoặc workspace khác. Hãy chọn đúng tài khoản cần đăng nhập lại.'); }
        upsertProfile(vault, auth);
        await this.save(vault);
        if (identity(auth).id === this.activeId) {
          await requireFileBackend(this.home, auth);
          await atomicWrite(path.join(this.home, 'auth.json'), auth);
          this.pendingReload = true;
        }
      } finally { cancel.dispose(); this.abortLogin = undefined; }
    });
  }

  async refresh(): Promise<void> {
    if (this.busy || this.disposed || !this.vault.profiles.length) { return; }
    try {
      await this.operation(async vault => {
        const current = await this.readActive();
        let activeBackendError: string | undefined;
        try { await requireFileBackend(this.home); } catch (error) { activeBackendError = safeError(error); }
        if (current && this.activeId) {
          const profile = vault.profiles.find(item => item.id === this.activeId);
          if (profile) { upsertProfile(vault, current); await this.save(vault); }
        }
        // Each account is independent. Request concurrently so one slow account
        // cannot prevent the other four from showing fresh quota.
        let persistQueue: Promise<void> = Promise.resolve();
        await Promise.all(vault.profiles.map(async profile => {
          try {
            if (profile.id === this.activeId && activeBackendError) { throw new Error(activeBackendError); }
            const usage = await this.runtime.queryManaged(profile.auth, async refreshed => {
              upsertProfile(vault, refreshed);
              const write = persistQueue.catch(() => undefined).then(() => this.save(vault));
              persistQueue = write;
              await write;
            }, profile.id === this.activeId ? this.home : undefined);
            this.usage.set(profile.id, usage);
          } catch (error) { this.usage.set(profile.id, { ...this.usage.get(profile.id), error: safeError(error) }); }
          this.changed.fire();
        }));
        await this.save(vault);
      });
    } catch (error) { this.report(error); }
  }

  async switchTo(id?: string): Promise<void> {
    if (!id) {
      const items: (vscode.QuickPickItem & { id?: string; action?: 'capture' | 'add' | 'open' })[] = this.vault.profiles.map(profile => ({
        label: profile.label, description: profile.id === this.activeId ? 'Đang chọn' : identity(profile.auth).email,
        detail: 'Chọn để áp dụng phiên và tải lại VS Code', id: profile.id
      }));
      if (items.length > 0) { items.push({ label: 'Quản lý tài khoản', kind: vscode.QuickPickItemKind.Separator }); }
      items.push({
        label: '$(account) Thêm tài khoản Codex đang đăng nhập',
        detail: 'Ghi nhớ phiên đang dùng để chuyển lại sau này. Không cần nhập mật khẩu.', action: 'capture'
      });
      if (this.vault.profiles.length < 5) {
        items.push({ label: '$(add) Đăng nhập tài khoản ChatGPT khác', detail: 'Đăng nhập lần đầu để thêm tài khoản vào danh sách.', action: 'add' });
      }
      items.push({ label: '$(dashboard) Xem tài khoản và quota', action: 'open' });
      const selection = await vscode.window.showQuickPick(items, {
        title: this.vault.profiles.length ? 'Chuyển tài khoản Codex' : 'Thêm tài khoản Codex đầu tiên',
        placeHolder: this.vault.profiles.length ? 'Chọn tài khoản cần dùng hoặc thêm tài khoản khác' : 'Chọn tài khoản đang đăng nhập hoặc đăng nhập tài khoản khác'
      });
      if (!selection) { return; }
      if (selection.action) {
        if (selection.action === 'capture') { await this.capture(); }
        if (selection.action === 'add') { await this.add(); }
        await vscode.commands.executeCommand('codexAccounts.dashboard.focus');
        return;
      }
      id = selection.id;
      if (!id) { return; }
    }
    await this.operation(async vault => {
      const target = vault.profiles.find(profile => profile.id === id);
      if (!target) { throw new Error('Không tìm thấy tài khoản đã chọn.'); }
      await requireFileBackend(this.home, target.auth);
      const current = await this.readActive();
      if (current) {
        // Validate before replacing; API-key and unsupported sessions need a separate workflow.
        const currentId = identity(current).id;
        const previous = vault.profiles.find(profile => profile.id === currentId);
        if (previous) { previous.auth = current; }
        vault.backup = current;
      }
      // Save rollback credentials before touching the shared Codex cache.
      await this.save(vault);
      await atomicWrite(path.join(this.home, 'auth.json'), target.auth);
      this.activeId = target.id;
      this.pendingReload = true;
    });
    await this.reloadIfConfigured();
  }

  async restore(): Promise<void> {
    await this.operation(async vault => {
      if (!vault.backup) { throw new Error('Chưa có phiên dự phòng để khôi phục.'); }
      await requireFileBackend(this.home, vault.backup);
      const backup = vault.backup;
      const current = await this.readActive();
      if (current) {
        const previous = vault.profiles.find(profile => profile.id === identity(current).id);
        if (previous) { previous.auth = current; }
      }
      vault.backup = current;
      await this.save(vault);
      await atomicWrite(path.join(this.home, 'auth.json'), backup);
      this.activeId = identity(backup).id;
      this.pendingReload = true;
    });
    await this.reloadIfConfigured();
  }

  private async reloadIfConfigured(): Promise<void> {
    if (this.config.get('reloadAfterSwitch', true)) { await vscode.commands.executeCommand('workbench.action.reloadWindow'); }
    else {
      const choice = await vscode.window.showInformationMessage('Đã chọn tài khoản. Tải lại VS Code để Codex dùng phiên mới.', 'Tải lại ngay');
      if (choice) { await vscode.commands.executeCommand('workbench.action.reloadWindow'); }
    }
  }

  async rename(id: string): Promise<void> {
    const profile = this.vault.profiles.find(item => item.id === id);
    if (!profile) { return; }
    const label = await vscode.window.showInputBox({ title: 'Tên tài khoản', value: profile.label, validateInput: value => value.trim() && value.length <= 60 ? undefined : 'Nhập tên từ 1 đến 60 ký tự.' });
    if (label === undefined) { return; }
    await this.operation(async vault => {
      const target = vault.profiles.find(item => item.id === id);
      if (target) { target.label = label.trim(); await this.save(vault); }
    });
  }

  async remove(id: string): Promise<void> {
    const profile = this.vault.profiles.find(item => item.id === id);
    if (!profile) { return; }
    const choice = await vscode.window.showWarningMessage(`Xóa “${profile.label}” khỏi danh sách đã lưu?`, { modal: true, detail: 'Phiên đang dùng trong Codex sẽ tiếp tục hoạt động. Thêm lại tài khoản sẽ cần đăng nhập.' }, 'Xóa tài khoản');
    if (!choice) { return; }
    await this.operation(async vault => {
      vault.profiles = vault.profiles.filter(item => item.id !== id);
      if (vault.backup && identity(vault.backup).id === id) { delete vault.backup; }
      this.usage.delete(id);
      await this.save(vault);
    });
  }

  private schedule(): void {
    if (this.timer) { clearInterval(this.timer); }
    if (this.config.get('autoRefresh', true)) { this.timer = setInterval(() => void this.refresh(), this.interval * 1000); }
  }

  async shutdown(): Promise<void> {
    this.disposed = true;
    if (this.timer) { clearInterval(this.timer); }
    this.abortLogin?.abort();
    await this.runtime.dispose();
  }
  dispose(): void { void this.shutdown(); this.subscriptions.forEach(item => item.dispose()); this.changed.dispose(); }
}
