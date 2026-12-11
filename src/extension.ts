import * as vscode from 'vscode';
import { AccountManager } from './manager';
import { Dashboard } from './dashboard';
import { limitBuckets, usedPercent } from './model';

let manager: AccountManager | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  manager = new AccountManager(context);
  const accounts = manager;
  const dashboard = new Dashboard(context, accounts);
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 80);
  const updateStatus = () => {
    const state = accounts.state();
    const active = state.profiles.find(item => item.active);
    const buckets = limitBuckets(active?.limits);
    const percent = usedPercent((buckets.find(([id]) => id === 'codex') ?? buckets[0])?.[1].primary);
    status.text = `$(account) ${active?.label ?? 'Codex Accounts'}${percent === undefined ? '' : ` · ${Math.round(100 - percent)}% còn lại`}`;
    status.command = state.profiles.length ? 'codexAccounts.switch' : 'codexAccounts.open';
    status.tooltip = state.profiles.length
      ? `Chuyển nhanh tài khoản Codex (${state.profiles.length}/5).${active?.error ? ` Dữ liệu cũ: ${active.error}` : ''}`
      : 'Bấm để thêm tài khoản Codex đầu tiên và xem quota.';
    status.show();
  };
  context.subscriptions.push(accounts, dashboard, status,
    vscode.window.registerWebviewViewProvider('codexAccounts.dashboard', dashboard),
    accounts.onDidChange(updateStatus));
  const commands: Record<string, () => Promise<unknown>> = {
    open: () => Promise.resolve(vscode.commands.executeCommand('codexAccounts.dashboard.focus')),
    add: () => accounts.add(), capture: () => accounts.capture(), switch: () => accounts.switchTo(),
    refresh: () => accounts.refresh(), restore: () => accounts.restore(),
    reload: () => Promise.resolve(vscode.commands.executeCommand('workbench.action.reloadWindow'))
  };
  for (const [name, action] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(`codexAccounts.${name}`, async () => {
      try { await action(); } catch (error) { accounts.report(error); void vscode.window.showErrorMessage(accounts.state().error ?? 'Không hoàn tất được thao tác.'); }
    }));
  }
  try { await accounts.initialize(); } catch (error) { accounts.report(error); }
  updateStatus();
}

export async function deactivate(): Promise<void> { await manager?.shutdown(); manager = undefined; }
