export function parseMetricNumber(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw) : null;
  const cleaned = String(raw ?? '').replace(/[,，\s+]/g, '').trim();
  if (!cleaned || /^[-—]+$/.test(cleaned)) return null;
  const match = cleaned.match(/^(-?\d+(?:\.\d+)?)\s*(万|亿|w|k|m)?$/i);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return null;
  const unit = (match[2] ?? '').toLowerCase();
  const mult = unit === '万' || unit === 'w' ? 10_000 : unit === '亿' ? 100_000_000 : unit === 'k' ? 1_000 : unit === 'm' ? 1_000_000 : 1;
  return Math.round(num * mult);
}
