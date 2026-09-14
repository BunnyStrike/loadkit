export function parseFlatpakProgress(line: string): number | null {
  const m = line.match(/(\d{1,3})\s*%/);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 0 && n <= 100 ? n : null;
}
export function bytePercent(received: number, total: number): number | null {
  if (!total || total <= 0) return null;
  return Math.min(100, Math.round((received / total) * 100));
}
