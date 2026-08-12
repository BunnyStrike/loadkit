export interface DeviceIdDeps {
  read(): string | null;
  write(id: string): void;
  generate(): string;
}

/**
 * A stable per-install id. Generated, NOT derived from hardware - it identifies this
 * installation for debugging, and nothing about the machine it runs on.
 */
export function resolveDeviceId(deps: DeviceIdDeps): string {
  const existing = deps.read();
  if (typeof existing === 'string' && existing.length > 0) return existing;
  const id = deps.generate();
  try {
    deps.write(id);
  } catch {
    // A device that cannot persist is still worth hearing from this session.
  }
  return id;
}
