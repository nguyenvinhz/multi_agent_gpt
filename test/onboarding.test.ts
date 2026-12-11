import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import type { AccountManager } from '../src/manager';
import type { ExtensionContext, QuickPickItem } from 'vscode';

function setup(choice: 'capture' | 'add' | 'open' | undefined) {
  const calls = { capture: 0, add: 0, commands: [] as string[], items: [] as (QuickPickItem & { action?: string })[], title: '' };
  class EventEmitter {
    readonly event = () => ({ dispose() {} });
    fire(): void {}
    dispose(): void {}
  }
  const vscode = {
    EventEmitter,
    QuickPickItemKind: { Separator: -1 },
    workspace: { onDidChangeConfiguration: () => ({ dispose() {} }) },
    window: {
      showQuickPick: async (items: typeof calls.items, options: { title: string }) => {
        calls.items = items; calls.title = options.title;
        return choice ? items.find(item => item.action === choice) : undefined;
      }
    },
    commands: { executeCommand: async (command: string) => { calls.commands.push(command); } }
  };
  // Load the real controller with the VS Code UI boundary stubbed. No credentials,
  // browser, app-server or installed VS Code state are touched by these tests.
  const filename = path.resolve(__dirname, '../src/manager.js');
  const localRequire = createRequire(filename);
  const factory = runInThisContext(`(function(require, module, exports) {\n${readFileSync(filename, 'utf8')}\n})`, { filename });
  const module = { exports: {} as { AccountManager: new (context: ExtensionContext) => AccountManager } };
  factory((name: string) => name === 'vscode' ? vscode : localRequire(name), module, module.exports);
  const manager = new module.exports.AccountManager({
    globalStorageUri: { fsPath: path.resolve('.tmp/onboarding-test-unused') },
    secrets: { onDidChange: () => ({ dispose() {} }) }
  } as unknown as ExtensionContext);
  manager.capture = async () => { calls.capture++; };
  manager.add = async () => { calls.add++; };
  return { manager, calls };
}

test('an empty switcher offers a current-account action and routes it without requesting login', async () => {
  const { manager, calls } = setup('capture');
  await manager.switchTo();
  assert.ok(calls.items.length > 0, 'The first-run picker must never be empty.');
  assert.match(calls.title, /đầu tiên/);
  assert.equal(calls.capture, 1);
  assert.equal(calls.add, 0);
  assert.deepEqual(calls.commands, ['codexAccounts.dashboard.focus']);
});

test('an empty switcher can start adding a different account', async () => {
  const { manager, calls } = setup('add');
  await manager.switchTo();
  assert.equal(calls.capture, 0);
  assert.equal(calls.add, 1);
  assert.deepEqual(calls.commands, ['codexAccounts.dashboard.focus']);
});

test('viewing quota from the empty switcher opens the dashboard without saving credentials', async () => {
  const { manager, calls } = setup('open');
  await manager.switchTo();
  assert.equal(calls.capture + calls.add, 0);
  assert.deepEqual(calls.commands, ['codexAccounts.dashboard.focus']);
});

test('dismissing the first-run switcher does not save credentials or start a browser', async () => {
  const { manager, calls } = setup(undefined);
  await manager.switchTo();
  assert.equal(calls.capture + calls.add, 0);
  assert.deepEqual(calls.commands, []);
});
