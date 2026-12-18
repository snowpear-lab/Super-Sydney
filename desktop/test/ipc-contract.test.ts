import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// IPC 契约：主进程注册的 handler 与 preload 暴露的 invoke 必须一一对应，参数个数一致。
// 不启动 Electron，直接静态扫描源码；拆分 main.ts 时用它防止漏挂通道或改错参数顺序。

const desktopDir = path.resolve(import.meta.dirname, '..');

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if ('([{<'.includes(char)) depth += 1;
    if (')]}>'.includes(char)) depth -= 1;
    if (char === ',' && depth === 0) { parts.push(current); current = ''; continue; }
    current += char;
  }
  if (current.trim()) parts.push(current);
  return parts.map(part => part.trim()).filter(Boolean);
}

function mainSources(): string[] {
  const files = [path.join(desktopDir, 'main.ts')];
  const ipcDir = path.join(desktopDir, 'ipc');
  if (fs.existsSync(ipcDir)) {
    for (const name of fs.readdirSync(ipcDir)) if (name.endsWith('.ts')) files.push(path.join(ipcDir, name));
  }
  return files.map(file => fs.readFileSync(file, 'utf8'));
}

function handlerArity(): Map<string, number> {
  const result = new Map<string, number>();
  const pattern = /ipcMain\.handle\('([^']+)',\s*(?:async\s*)?\(([^)]*)\)/g;
  for (const source of mainSources()) {
    for (const match of source.matchAll(pattern)) {
      assert.ok(!result.has(match[1]), `重复注册的通道：${match[1]}`);
      const params = splitTopLevel(match[2]);
      result.set(match[1], Math.max(0, params.length - 1));
    }
  }
  return result;
}

function preloadArity(): Map<string, number> {
  const source = fs.readFileSync(path.join(desktopDir, 'preload.ts'), 'utf8');
  const result = new Map<string, number>();
  for (const match of source.matchAll(/ipcRenderer\.invoke\('([^']+)'((?:,[^)]*)?)\)/g)) {
    result.set(match[1], splitTopLevel(match[2].replace(/^,/, '')).length);
  }
  return result;
}

test('every preload invoke has a main-process handler with the same arity', () => {
  const handlers = handlerArity();
  const invokes = preloadArity();
  assert.ok(handlers.size > 0 && invokes.size > 0, '扫描结果为空，正则可能已失效');
  assert.deepEqual([...invokes.keys()].sort(), [...handlers.keys()].sort());
  for (const [channel, count] of invokes) {
    assert.equal(handlers.get(channel), count, `${channel} 参数个数不一致：preload ${count}，handler ${handlers.get(channel)}`);
  }
});

test('video publisher IPC contract exposes view controls and batch publishing', () => {
  const handlers = handlerArity();
  const invokes = preloadArity();
  const expected: Record<string, number> = {
    'video-publish:view:state': 1,
    'video-publish:view:open': 1,
    'video-publish:view:close': 0,
    'video-publish:view:bounds': 1,
    'video-publish:view:navigate': 2,
    'video-publish:view:go': 2,
    'video-publish:view:external': 1,
    'video-publish:run': 3
  };
  for (const [channel, arity] of Object.entries(expected)) {
    assert.equal(handlers.get(channel), arity, `${channel} 主进程参数数量不符合发布契约`);
    assert.equal(invokes.get(channel), arity, `${channel} preload 参数数量不符合发布契约`);
  }
});

test('video collection keeps website navigation, anchoring and confirmed downloads separate', () => {
  const handlers = handlerArity();
  const invokes = preloadArity();
  for (const [channel, arity] of Object.entries({
    'video-platform:list': 0, 'video-platform:save': 1, 'video-platform:remove': 1,
    'video-collect:view:state': 1, 'video-collect:view:open': 1, 'video-collect:view:close': 0,
    'video-collect:view:bounds': 1, 'video-collect:view:go': 2, 'video-collect:view:source': 2,
    'video-collect:search': 2, 'video-collect:picker': 1, 'video-collect:remove': 1, 'video-collect:run': 1,
    'video-collect:search:refresh': 2, 'video-collect:results:run': 1, 'video-collect:topics:summarize': 1,
    'video-collect:list': 0, 'video-collect:reveal': 1, 'video-collect:reveal-copy': 1,
    'video-collect:save-copy': 1, 'video-collect:retry': 1
  })) {
    assert.equal(handlers.get(channel), arity, channel);
    assert.equal(invokes.get(channel), arity, channel);
  }
});

test('app update IPC is exposed only through the main renderer contract', () => {
  const handlers = handlerArity();
  const invokes = preloadArity();
  const expected: Record<string, number> = {
    'app-update:state': 0,
    'app-update:check': 0,
    'app-update:download': 0,
    'app-update:install': 0
  };
  for (const [channel, arity] of Object.entries(expected)) {
    assert.equal(handlers.get(channel), arity, `${channel} 主进程参数数量不符合更新契约`);
    assert.equal(invokes.get(channel), arity, `${channel} preload 参数数量不符合更新契约`);
  }
  const preload = fs.readFileSync(path.join(desktopDir, 'preload.ts'), 'utf8');
  assert.match(preload, /onAppUpdateChanged:\s*callback\s*=>\s*\{[\s\S]*?ipcRenderer\.on\('app-update:changed'/);
  assert.match(preload, /onAppUpdateChanged:[\s\S]*?return\s*\(\)\s*=>\s*ipcRenderer\.removeListener\('app-update:changed'/);
});

test('ops hub and publish pack IPC contract matches preload', () => {
  const handlers = handlerArity();
  const invokes = preloadArity();
  const expected: Record<string, number> = {
    'video-publish:pack:get': 1,
    'video-publish:pack:save': 2,
    'video-publish:pack:generate': 1,
    'video-publish:pack:variants': 1,
    'video-publish:direct:pick-video': 0,
    'video-publish:direct:pick-cover': 0,
    'video-publish:direct:import-copy': 1,
    'video-publish:direct:create': 1,
    'video-publish:direct:attach-video': 3,
    'video-publish:direct:attach-cover': 2,
    'ops:overview': 0,
    'ops:episode:upsert': 1,
    'ops:episode:delete': 1,
    'ops:task:update': 4,
    'ops:review:get': 2,
    'ops:sync:run': 1,
    'ops:feishu:get': 0,
    'ops:feishu:save': 1,
    'ops:feishu:test': 0,
    'ops:feishu:notify-daily': 0,
    'ops:feishu:notify-review': 2
  };
  for (const [channel, arity] of Object.entries(expected)) {
    assert.equal(handlers.get(channel), arity, `${channel} 主进程参数数量不符合契约`);
    assert.equal(invokes.get(channel), arity, `${channel} preload 参数数量不符合契约`);
  }
});
