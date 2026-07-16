import { crc32 } from 'crc';

export function preliminaryId(exe: string, name: string): bigint {
  const key = exe + name;
  const top = BigInt(crc32(key)) | 0x80000000n;
  return (top << 32n) | 0x02000000n;
}
export function bigPictureAppId(exe: string, name: string): string {
  return String(preliminaryId(exe, name));
}
export function gridAppId(exe: string, name: string): string {
  return String(preliminaryId(exe, name) >> 32n);
}
export function shortcutId(exe: string, name: string): number {
  return Number((preliminaryId(exe, name) >> 32n) - 0x100000000n);
}
