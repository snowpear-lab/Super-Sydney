import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const cornerWidth = 96;
const cornerHeight = 64;
const cornerSize = cornerWidth * cornerHeight;

function hasBadge(corner: Buffer): boolean {
  for (let height = 17; height <= 25; height++) {
    const width = height * 2;
    for (let top = 4; top <= cornerHeight - height - 4; top++) {
      for (let left = 4; left <= cornerWidth - width - 4; left++) {
        const pixel = (column: number, row: number) => corner[(top + row) * cornerWidth + left + column];
        if (pixel(height, 2) < 220 || pixel(height, height - 3) < 220 ||
            pixel(2, height >> 1) < 220 || pixel(width - 3, height >> 1) < 220) continue;
        if (pixel(0, 0) > 200 || pixel(width - 1, 0) > 200 ||
            pixel(0, height - 1) > 200 || pixel(width - 1, height - 1) > 200) continue;
        let bright = 0;
        let dark = 0;
        for (let column = 5; column < width - 5; column++) {
          if (pixel(column, 3) >= 220 && pixel(column, height - 4) >= 220) bright++;
          for (let row = 6; row < height - 6; row++) if (pixel(column, row) < 165) dark++;
        }
        const ink = dark / ((width - 10) * (height - 12));
        if (bright >= (width - 10) * 0.85 && ink > 0.27 && ink < 0.78) return true;
      }
    }
  }
  return false;
}

export async function hasXhsWatermark(file: string, ffmpeg = 'ffmpeg'): Promise<boolean> {
  const filter = [
    "select='isnan(prev_selected_t)+gte(t-prev_selected_t,2)',scale=360:360:force_original_aspect_ratio=increase,format=gray,split[upper][lower]",
    `[upper]crop=${cornerWidth}:${cornerHeight}:0:0[first]`,
    `[lower]crop=${cornerWidth}:${cornerHeight}:iw-${cornerWidth}:ih-${cornerHeight}[second]`,
    '[first][second]vstack'
  ];
  const { stdout } = await run(ffmpeg, [
    '-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm',
    '-t', '7', '-i', file, '-an', '-vf', filter.join(';'),
    '-frames:v', '4', '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'
  ], { encoding: 'buffer', windowsHide: true, timeout: 30_000 }).catch(() => {
    throw new Error('无法检查小红书视频水印，请确认 FFmpeg 可用且视频能播放');
  });
  if (!stdout.length || stdout.length % (cornerSize * 2)) throw new Error('未读到完整视频画面，无法检查小红书水印');
  for (let offset = 0; offset < stdout.length; offset += cornerSize) {
    if (hasBadge(stdout.subarray(offset, offset + cornerSize))) return true;
  }
  return false;
}
