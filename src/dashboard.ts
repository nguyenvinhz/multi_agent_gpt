import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { AccountManager } from './manager';

export class Dashboard implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private readonly changed: vscode.Disposable;
  constructor(private readonly context: vscode.ExtensionContext, private readonly manager: AccountManager) {
    this.changed = manager.onDidChange(() => this.update());
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')] };
    const nonce = randomBytes(24).toString('base64');
    const script = view.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'dashboard.js'));
    const style = view.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'dashboard.css'));
    view.webview.html = `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}';">
      <link href="${style}" rel="stylesheet"><title>Codex Accounts</title></head>
      <body><main>
        <header><div class="eyebrow">CODEX ACCOUNTS</div><div class="heading"><h1>Tài khoản của bạn</h1><span id="count" class="counter">0 / 5</span></div><p class="intro">Một nơi để chuyển tài khoản và theo dõi quota.</p></header>
        <div class="toolbar"><button id="add" class="primary" data-action="add">＋ Thêm tài khoản</button><button id="refresh" data-action="refresh" aria-label="Cập nhật quota">↻ Cập nhật</button></div>
        <div class="connection"><span id="activity" class="dot"></span><span id="schedule">Đang kết nối…</span></div>
        <div id="error" class="banner error" role="alert" hidden></div>
        <div id="reload" class="banner" hidden>Đã đổi phiên lưu. Tải lại VS Code để Codex dùng tài khoản mới.<button data-action="reload">Tải lại ngay</button></div>
        <section id="profiles" aria-label="Danh sách tài khoản"></section>
        <section id="empty" class="empty" hidden><div class="empty-icon">◎</div><h2>Bắt đầu với tài khoản đầu tiên</h2><p>Đăng nhập ChatGPT một lần cho mỗi tài khoản. Các lần chuyển sau dùng phiên đã lưu.</p><button data-action="capture">Lưu tài khoản Codex hiện tại</button></section>
        <button id="capture" class="text-button" data-action="capture">＋ Lưu tài khoản Codex đang dùng</button>
        <footer><p>Quota từ máy chủ Codex · Có thể có độ trễ cập nhật.</p><p>Chuyển tài khoản sẽ tải lại cửa sổ VS Code theo cài đặt. Hãy chờ tác vụ Codex đang chạy hoàn tất.</p><button class="text-button" data-action="settings">Cài đặt</button></footer>
      </main><script nonce="${nonce}" src="${script}"></script></body></html>`;
    view.webview.onDidReceiveMessage(async (message: unknown) => {
      if (!message || typeof message !== 'object') { return; }
      const { action, id } = message as { action?: unknown; id?: unknown };
      if (typeof action !== 'string') { return; }
      if (['switch', 'rename', 'remove', 'relogin'].includes(action) && (typeof id !== 'string' || !this.manager.state().profiles.some(item => item.id === id))) { return; }
      try {
        switch (action) {
          case 'ready': this.update(); break;
          case 'add': await this.manager.add(); break;
          case 'capture': await this.manager.capture(); break;
          case 'refresh': await this.manager.refresh(); break;
          case 'switch': await this.manager.switchTo(id as string); break;
          case 'rename': await this.manager.rename(id as string); break;
          case 'remove': await this.manager.remove(id as string); break;
          case 'relogin': await this.manager.relogin(id as string); break;
          case 'reload': await vscode.commands.executeCommand('workbench.action.reloadWindow'); break;
          case 'settings': await vscode.commands.executeCommand('workbench.action.openSettings', 'codexAccounts'); break;
        }
      } catch (error) { this.manager.report(error); }
    }, undefined, this.context.subscriptions);
    view.onDidChangeVisibility(() => { if (view.visible) { this.update(); } }, undefined, this.context.subscriptions);
    view.onDidDispose(() => { this.view = undefined; }, undefined, this.context.subscriptions);
    this.update();
  }

  private update(): void { if (this.view) { void this.view.webview.postMessage({ type: 'state', state: this.manager.state() }); } }
  dispose(): void { this.changed.dispose(); }
}
