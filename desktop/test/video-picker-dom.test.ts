import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';

test('选片器从渲染后的搜索卡片锚定作品，跟随页面更新并在验证时停止', async context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sydney-picker-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
  await build({
    configFile: false, logLevel: 'error',
    build: {
      outDir: directory,
      lib: { entry: path.resolve('desktop/video-picker.ts'), formats: ['cjs'], fileName: () => 'picker.cjs' },
      rollupOptions: { external: ['electron'] }
    }
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const electron = createRequire(import.meta.url)('electron');
  const result = spawnSync(electron, [`--user-data-dir=${directory}`, path.join(import.meta.dirname, 'video-picker-fixture.cjs')], {
    env, timeout: 30_000, windowsHide: true, encoding: 'utf8'
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
