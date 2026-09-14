declare module 'steam-shortcut-editor' {
  export interface ParseOptions {
    autoConvertArrays?: boolean;
    autoConvertBooleans?: boolean;
    dateProperties?: string[];
  }
  export function parseBuffer(buf: Buffer, opts?: ParseOptions): { shortcuts?: unknown };
  export function writeBuffer(obj: unknown): Buffer;
}
