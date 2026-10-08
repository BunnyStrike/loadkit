import { useCallback, useEffect, useRef, useState } from 'react';
import { setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { ModOperation, ModPreview, ModView } from '@shared/mods';
import { useFocusScroll } from '../lib/useFocusScroll';
import { useHoverFocus } from '../lib/useHoverFocus';
function Action({
  id,
  children,
  onClick,
  disabled = false,
}: {
  id: string;
  children: React.ReactNode;
  onClick(): void;
  disabled?: boolean;
}) {
  const { ref, focused, focusKey } = useFocusable({
    focusKey: id,
    onFocus: useFocusScroll(),
    onEnterPress: () => {
      if (!disabled) onClick();
    },
  });
  const hover = useHoverFocus(focusKey);
  return (
    <button
      ref={ref}
      type="button"
      data-focusable="true"
      aria-disabled={disabled}
      onMouseEnter={hover}
      onClick={() => {
        if (!disabled) onClick();
      }}
      className={`focus-ring rounded-sm2 border border-line bg-surface px-3 py-2 text-[0.85em] ${focused ? 'is-focused' : ''} ${disabled ? 'text-muted' : 'text-fg'}`}
    >
      {children}
    </button>
  );
}
export function ManagedModPanel({ gameKey }: { gameKey: string }) {
  const [views, setViews] = useState<ModView[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ value: ModPreview; operation: ModOperation; id: string } | null>(
    null,
  );
  const working = useRef(false),
    live = useRef(true),
    token = useRef<string | null>(null);
  const refresh = useCallback(async () => {
    const rows = await window.loadkit.mods.list(gameKey);
    if (live.current) setViews(rows);
  }, [gameKey]);
  useEffect(() => {
    live.current = true;
    void refresh().catch(() => {
      if (live.current) setError('Mod information is unavailable. Choose your Steam folder or try again.');
    });
    return () => {
      live.current = false;
      if (token.current) void window.loadkit.mods.cancel(token.current);
    };
  }, [refresh]);
  async function run(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      if (live.current) setError(e instanceof Error ? e.message : 'The mod operation could not finish.');
    } finally {
      working.current = false;
      if (live.current) setBusy(false);
    }
  }
  async function prepare(view: ModView, operation: ModOperation) {
    await run(async () => {
      const value = await window.loadkit.mods.prepare(view.installationId, view.modId, operation);
      if (!value) return;
      if (!live.current) {
        await window.loadkit.mods.cancel(value.token);
        return;
      }
      token.current = value.token;
      setPreview({ value, operation, id: view.installationId });
      setTimeout(() => setFocus('managed-mod-confirm'), 0);
    });
  }
  async function finish(commit: boolean) {
    if (!preview) return;
    await run(async () => {
      const p = preview;
      token.current = null;
      setPreview(null);
      if (commit) {
        const result = await window.loadkit.mods.commit(p.value.token);
        if (!result.ok) setError(result.reason ?? 'The change needs recovery.');
      } else await window.loadkit.mods.cancel(p.value.token);
      await refresh();
      setTimeout(() => setFocus(`managed-mod-source-${p.id}`), 0);
    });
  }
  return (
    <section className="mt-5" aria-label="They Hunger mod">
      <h2 className="font-display text-[0.8em] uppercase tracking-wide text-muted-2">Mods</h2>
      <div className="mt-2 rounded-sm2 border border-line p-3">
        <h3 className="font-display text-fg">They Hunger</h3>
        <p className="mt-1 text-[0.85em] text-muted">
          The Half-Life horror trilogy. Requires your own Half-Life installation and mod archive.
        </p>
        {views.map((view) => (
          <div key={view.installationId} className="mt-3">
            {views.length > 1 && <p className="break-all text-[0.8em] text-muted">{view.location}</p>}
            <p role="status" className="mb-2 text-[0.85em] text-muted">
              {view.status === 'installed' ? 'Installed. ' : ''}
              {view.reason}
            </p>
            <div className="flex flex-wrap gap-2">
              <Action
                id={`managed-mod-source-${view.installationId}`}
                disabled={busy}
                onClick={() => void run(() => window.loadkit.mods.openSource(view.modId))}
              >
                Get mod archive
              </Action>
              {view.canImport && (
                <Action
                  id={`managed-mod-import-${view.installationId}`}
                  disabled={busy || !!preview}
                  onClick={() => void prepare(view, view.status === 'installed' ? 'update' : 'install')}
                >
                  {view.status === 'installed' ? 'Choose update archive' : 'Import archive'}
                </Action>
              )}
              {view.canLaunch && (
                <Action
                  id={`managed-mod-play-${view.installationId}`}
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const result = await window.loadkit.mods.launch(view.installationId, view.modId);
                      if (!result.ok) throw new Error(result.reason);
                    })
                  }
                >
                  Play They Hunger
                </Action>
              )}
              {view.canRemove && (
                <Action
                  id={`managed-mod-remove-${view.installationId}`}
                  disabled={busy || !!preview}
                  onClick={() => void prepare(view, 'remove')}
                >
                  Remove mod
                </Action>
              )}
              {view.canRecover && (
                <Action
                  id={`managed-mod-recover-${view.installationId}`}
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const result = await window.loadkit.mods.recover(view.installationId, view.modId);
                      if (!result.ok) throw new Error(result.reason);
                      await refresh();
                    })
                  }
                >
                  Restore interrupted change
                </Action>
              )}
            </div>
          </div>
        ))}
        {!views.length && (
          <Action
            id="managed-mod-source"
            disabled={busy}
            onClick={() => void run(() => window.loadkit.mods.openSource('they-hunger'))}
          >
            Get mod archive
          </Action>
        )}
        {preview && (
          <div className="mt-3 rounded-sm2 border border-line p-3">
            <p>
              {preview.value.add} files added, {preview.value.replace} replaced, {preview.value.remove}{' '}
              removed.
            </p>
            <details>
              <summary>View affected files</summary>
              <ul className="max-h-48 overflow-auto text-[0.8em]">
                {preview.value.paths.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </details>
            <p className="my-2 text-[0.85em] text-muted">
              Your saves and files outside this mod stay in place. Changed mod files will stop this operation.
            </p>
            <div className="flex gap-2">
              <Action id="managed-mod-confirm" disabled={busy} onClick={() => void finish(true)}>
                {preview.operation === 'remove' ? 'Confirm removal' : 'Confirm installation'}
              </Action>
              <Action id="managed-mod-cancel" disabled={busy} onClick={() => void finish(false)}>
                Cancel
              </Action>
            </div>
          </div>
        )}
        <div className="mt-3">
          <Action
            id="managed-mod-steam-folder"
            disabled={busy || !!preview}
            onClick={() =>
              void run(async () => {
                if (await window.loadkit.mods.chooseSteamRoot()) await refresh();
              })
            }
          >
            Choose Steam folder
          </Action>
        </div>
        {busy && (
          <p role="status" className="mt-2 text-muted">
            Working…
          </p>
        )}
        {error && (
          <p role="alert" className="mt-2 text-[0.85em] text-[color:var(--danger,#ff5f6d)]">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
