import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';

test('从无链接搜索卡片直接锚定、取消和下载，遇到验证或页面切换停止', async context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sydney-picker-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
  await build({
    configFile: false, logLevel: 'error',
    build: {
      outDir: path.join(directory, 'preload'),
      lib: {
        entry: { 'video-picker': path.resolve('desktop/video-picker.ts'), preload: path.resolve('desktop/preload.ts') },
        formats: ['cjs'], fileName: (_format, name) => `${name}.js`
      },
      rollupOptions: { external: ['electron'] }
    }
  });
  await build({
    configFile: false, logLevel: 'error',
    build: {
      outDir: path.join(directory, 'main'), ssr: true,
      rollupOptions: {
        input: ['desktop/services/video-picker-navigation.ts', 'desktop/services/video-publisher-view.ts',
          'desktop/services/video-platforms.ts', 'desktop/ipc/video-collector.ts', 'desktop/services/video-render.ts'],
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: '[name].cjs', chunkFileNames: '[name]-[hash].cjs' }
      }
    }
  });
  await build({
    configFile: false, logLevel: 'error', define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      outDir: path.join(directory, 'renderer'),
      lib: { entry: path.resolve('desktop/test/video-collector-renderer.tsx'), formats: ['iife'], name: 'Collector', fileName: () => 'index.js' }
    }
  });
  const sample = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=64x64:r=5',
    '-t', '1', '-c:v', 'mpeg4', '-movflags', '+faststart', path.join(directory, 'sample.mp4')], { windowsHide: true });
  if (sample.error?.message.includes('ENOENT')) context.diagnostic('未安装 FFmpeg，跳过 MP4 文件写入检查');
  else {
    assert.equal(sample.status, 0, sample.stderr?.toString());
    const flags = 'empty_moov+frag_keyframe+default_base_moof';
    const tracks = spawnSync('ffmpeg', [
      '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=160x120:r=25:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-map', '0:v', '-c:v', 'libx264', '-profile:v', 'baseline', '-level:v', '3.0', '-movflags', flags, path.join(directory, 'picture.mp4'),
      '-map', '1:a', '-c:a', 'aac', '-movflags', flags, path.join(directory, 'sound.mp4')
    ], { windowsHide: true });
    assert.equal(tracks.status, 0, tracks.stderr?.toString());
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const electron = createRequire(import.meta.url)('electron');
  const result = spawnSync(electron, [`--user-data-dir=${directory}`, path.join(import.meta.dirname, 'video-picker-fixture.cjs')], {
    env, timeout: 60_000, windowsHide: true, encoding: 'utf8'
  });
  if (result.error) throw new Error(`${result.error.message}\n${result.stderr || result.stdout}`);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
