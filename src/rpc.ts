import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import { EventEmitter } from 'node:events';

export class RpcError extends Error {
  constructor(readonly code: number, message: string) { super(message); this.name = 'RpcError'; }
}
interface Pending { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }

export class CodexRpc {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly lines: Interface;
  private readonly pending = new Map<number, Pending>();
  private readonly events = new EventEmitter();
  private nextId = 1;
  private stopped = false;
  private failure?: Error;
  private readonly exited: Promise<void>;

  constructor(executable: string, home: string, args = ['app-server', '--listen', 'stdio://']) {
    const environment: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: home };
    // Use the persisted ChatGPT identity, never inherited API or workload credentials.
    for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_IDENTITY_TOKEN_FILE', 'CODEX_REMOTE_TOKEN']) { delete environment[key]; }
    this.child = spawn(executable, args, { env: environment, cwd: home, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    this.exited = new Promise(resolve => { this.child.once('close', () => resolve()); });
    this.lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    this.lines.on('line', line => this.receive(line));
    // Codex may write diagnostics containing URLs or credentials. Do not forward stderr.
    this.child.stderr.resume();
    this.child.stdin.on('error', () => this.fail(new Error('Không thể gửi yêu cầu tới Codex.')));
    this.child.on('error', () => this.fail(new Error('Không khởi động được Codex CLI. Kiểm tra đường dẫn binary Codex trong Settings.')));
    this.child.on('exit', code => this.fail(new Error(`Codex app-server đã dừng (mã ${code ?? 'không xác định'}).`)));
  }

  async initialize(): Promise<void> {
    await this.request('initialize', { clientInfo: { name: 'codex_account_deck', title: 'Codex Accounts', version: '0.1.1' }, capabilities: { experimentalApi: true } });
    this.notify('initialized', {});
  }

  request<T>(method: string, params: unknown = {}, timeout = 25_000): Promise<T> {
    if (this.stopped || this.failure) { return Promise.reject(this.failure ?? new Error('Kết nối Codex đã đóng.')); }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Codex không phản hồi ${method} trong thời gian cho phép.`)); }, timeout);
      this.pending.set(id, { resolve: value => resolve(value as T), reject, timer });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: unknown): void { this.write({ method, params }); }

  waitFor<T>(method: string, predicate: (value: T) => boolean, timeout = 180_000, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); this.events.off(method, handler); this.events.off('failed', onFailure); signal?.removeEventListener('abort', onAbort); };
      const handler = (value: T) => { if (predicate(value)) { cleanup(); resolve(value); } };
      const onFailure = (error: Error) => { cleanup(); reject(error); };
      const onAbort = () => onFailure(new Error('Đã hủy đăng nhập.'));
      const timer = setTimeout(() => onFailure(new Error('Hết thời gian đăng nhập. Hãy thử thêm tài khoản lại.')), timeout);
      this.events.on(method, handler);
      this.events.on('failed', onFailure);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) { onAbort(); } else if (this.failure) { onFailure(this.failure); }
    });
  }

  private write(message: unknown): void {
    if (!this.child.stdin.destroyed) { this.child.stdin.write(`${JSON.stringify(message)}\n`); }
  }

  private receive(line: string): void {
    let message: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string } };
    try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== 'object') { return; }
    if (message.method) {
      if (message.id !== undefined) {
        // Never approve tool execution or respond with secrets to an unexpected server request.
        this.write({ id: message.id, error: { code: -32601, message: 'Unsupported by account monitor' } });
      } else { this.events.emit(message.method, message.params); }
      return;
    }
    if (message.id === undefined) { return; }
    const pending = this.pending.get(message.id);
    if (!pending) { return; }
    clearTimeout(pending.timer);
    this.pending.delete(message.id);
    if (message.error) {
      // Server error text can contain OAuth state or tokens. Expose only stable categories.
      const description = /401|unauthoriz|refresh.token|reused|expired|login|sign.in/i.test(message.error.message) ? 'Phiên đã hết hạn hoặc bị thu hồi. Hãy đăng nhập lại tài khoản.'
        : /429|too.many|rate.limit/i.test(message.error.message) ? 'Máy chủ đang giới hạn tần suất. Hãy thử lại sau.'
        : 'Không lấy được dữ liệu từ Codex. Kiểm tra kết nối và phiên đăng nhập.';
      pending.reject(new RpcError(message.error.code, description));
    } else { pending.resolve(message.result); }
  }

  private fail(error: Error): void {
    if (this.failure) { return; }
    this.failure = error;
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); }
    this.pending.clear();
    this.events.emit('failed', error);
  }

  async dispose(): Promise<void> {
    if (this.stopped) { return; }
    this.stopped = true;
    this.fail(new Error('Kết nối Codex đã đóng.'));
    this.lines.close();
    this.child.stdin.end();
    // End the process before reading refreshed credentials or removing its temporary home.
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.exited, new Promise<void>(resolve => { timer = setTimeout(() => { this.child.kill(); resolve(); }, 1_500); })]);
    if (timer) { clearTimeout(timer); }
    let killTimer: NodeJS.Timeout | undefined;
    await Promise.race([this.exited, new Promise<void>(resolve => { killTimer = setTimeout(resolve, 1_500); })]);
    if (killTimer) { clearTimeout(killTimer); }
  }
}
