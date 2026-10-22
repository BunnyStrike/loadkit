import type { DeveloperStatus } from '@shared/types';

/** The same message wherever a firewall is in the way: nothing is changed for the person. */
export function FirewallNote({ command }: { command?: string }) {
  return (
    <div role="alert" className="mt-3 text-[0.82em] text-warn">
      <p>Your firewall blocks developer access. Run this yourself to allow it:</p>
      {command && <code className="mt-1 block break-all font-mono text-fg">{command}</code>}
    </div>
  );
}

/** Folders sshd would reject (StrictModes), one line each with the fix. */
export function KeyFolderProblems({ problems }: { problems?: DeveloperStatus['keyFolderProblems'] }) {
  if (!problems || problems.length === 0) return null;
  return (
    <div role="alert" data-testid="developer-folder-problems" className="mt-3 text-[0.82em] text-warn">
      <p>SSH will ignore your key until these folders aren't writable by others:</p>
      <ul className="mt-1 list-none space-y-1 p-0">
        {problems.map((p) => (
          <li key={p.dir}>
            <span className="font-mono text-fg">{p.dir}</span>
            <span className="block font-mono text-muted">Fix: {p.command}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
