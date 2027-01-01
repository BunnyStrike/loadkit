import type { ManagedGameInstall } from '../../shared/game-install';

/** Sends install updates to the windows only while the job's own Loadkit user is signed in. A job can outlive a
 * sign-out, and its name, folder and progress are not for the next person. The latest update per job wins, so a slow
 * owner lookup never builds up a queue. */
export function createOwnerUpdates(d: {
  getToken(): string | null;
  getOwner(token: string): Promise<string | null>;
  send(channel: string, job: ManagedGameInstall): void;
}) {
  const waiting = new Map<string, { channel: string; job: ManagedGameInstall; owner: string }>();
  let running = false;
  async function flush() {
    if (running) return;
    running = true;
    try {
      while (waiting.size) {
        const token = d.getToken();
        const user = token ? await d.getOwner(token).catch(() => null) : null;
        const updates = [...waiting.values()];
        waiting.clear();
        if (!user || d.getToken() !== token) continue;
        for (const { channel, job, owner } of updates)
          if (owner === user) { try { d.send(channel, job); } catch { /* a closing window must not stop an install */ } }
      }
    } finally { running = false; }
  }
  return (channel: string, job: ManagedGameInstall, owner: string) => {
    waiting.set(`${channel}:${job.id}`, { channel, job, owner });
    void flush().catch(() => {});
  };
}
