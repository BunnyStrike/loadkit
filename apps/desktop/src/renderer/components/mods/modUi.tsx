import type { ReactNode } from 'react';
import type { ButtonVariant } from '@novalite/rig-ui';
import { STEAM_CHANGE_COPY } from '@shared/mods';
import type { ModView } from '@shared/mods';
import { FocusButton } from '../FocusButton';
import type { ModControl, ModOperations } from './useModOperations';

/** A busy action stays focusable (aria-disabled) so the D-pad never loses its place mid-operation. */
export function ModAction({ id, children, onClick, disabled = false, variant = 'secondary' }: {
  id: string;
  children: ReactNode;
  onClick(): void;
  disabled?: boolean;
  variant?: ButtonVariant;
}) {
  return (
    <FocusButton focusKey={id} variant={variant} scrollOnFocus hoverFocus ariaDisabled={disabled}
      onPress={() => { if (!disabled) onClick(); }}>
      {children}
    </FocusButton>
  );
}

type Keys = (control: ModControl, view?: ModView) => string;

/** "Steam will restart for a few seconds to finish this." with Restart and Cancel. Cancel comes first in the tab order's intent: the
 *  caller puts the controller on it. */
export function RestartConfirm({ label, restartKey, cancelKey, busy, onRestart, onCancel }: {
  label: string; restartKey: string; cancelKey: string; busy: boolean; onRestart(): void; onCancel(): void;
}) {
  return (
    <div role="group" aria-label={label} className="mt-2 rounded-sm2 border border-line p-3">
      <p>{STEAM_CHANGE_COPY.confirm}</p>
      <div className="mt-2 flex gap-2">
        <ModAction id={restartKey} variant="primary" disabled={busy} onClick={onRestart}>Restart</ModAction>
        <ModAction id={cancelKey} variant="ghost" disabled={busy} onClick={onCancel}>Cancel</ModAction>
      </div>
    </div>
  );
}

/** The Steam settings a route still needs, with the way to make them (or to check again once they were made in Steam). */
export function SetupSteps({ view, ops, keys }: { view: ModView; ops: ModOperations; keys: Keys }) {
  const setup = view.setup;
  if (!setup) return null;
  return (
    <div className="mb-3">
      <p className="text-[0.85em] text-fg">Set up Half-Life in Steam first:</p>
      <ol className="mt-1 space-y-1 text-[0.85em]">
        {setup.steps.map((step) => (
          <li key={step.id} className={step.done ? 'text-muted line-through' : 'text-fg'}>
            <span aria-hidden="true">{step.done ? '✓ ' : '○ '}</span>
            <span className="sr-only">{step.done ? 'Done: ' : 'To do: '}</span>
            {step.label}
          </li>
        ))}
      </ol>
      {setup.steamRunning && !setup.canConfigure && (
        <p className="mt-1 text-[0.8em] text-muted">Make these changes in Steam, then choose Check again.</p>
      )}
      {setup.note && <p className="mt-1 text-[0.8em] text-muted">{setup.note}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {setup.canConfigure && (
          <ModAction id={keys('configure', view)} variant="primary" disabled={ops.busy} onClick={() => void ops.setUpSteam(view, false)}>
            Set up Steam for me
          </ModAction>
        )}
        <ModAction id={keys('recheck', view)} disabled={ops.busy} onClick={() => void ops.run(async () => { await ops.settle(false); })}>
          Check again
        </ModAction>
      </div>
      {ops.confirmSteam?.installationId === view.installationId && (
        <RestartConfirm label="Restart Steam" restartKey={keys('steam-restart', view)} cancelKey={keys('steam-cancel', view)} busy={ops.busy}
          onRestart={() => { ops.closeSteamConfirm(view); void ops.setUpSteam(view, true); }}
          onCancel={() => ops.closeSteamConfirm(view)} />
      )}
    </div>
  );
}

/** The restart question for a Steam tile. */
export function TileRestartConfirm({ view, ops, keys }: { view: ModView; ops: ModOperations; keys: Keys }) {
  if (ops.confirmTile?.installationId !== view.installationId) return null;
  return (
    <RestartConfirm label="Restart Steam to change the tile" restartKey={keys('tile-restart', view)} cancelKey={keys('tile-cancel', view)} busy={ops.busy}
      onRestart={() => { ops.closeTileConfirm(view); void ops.changeTile(ops.confirmTile!, true); }}
      onCancel={() => ops.closeTileConfirm(view)} />
  );
}

/** What an install, update, repair or removal will change, and the confirm that makes it happen. */
export function PreviewCard({ ops, keys }: { ops: ModOperations; keys: Keys }) {
  const { preview } = ops;
  if (!preview) return null;
  return (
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
      {preview.value.removesSteamTile && <p className="my-2 text-[0.85em] text-muted">Its Steam tile will be removed too.</p>}
      {preview.value.restartsSteam && <p className="my-2">{STEAM_CHANGE_COPY.confirm}</p>}
      <div className="flex gap-2">
        <ModAction id={keys('confirm')} variant={preview.operation === 'remove' ? 'danger' : 'primary'} disabled={ops.busy} onClick={() => void ops.finish(true)}>
          {preview.operation === 'remove' ? 'Confirm removal' : preview.purpose === 'repair' ? 'Confirm repair' : 'Confirm installation'}
        </ModAction>
        <ModAction id={keys('cancel')} variant="ghost" disabled={ops.busy} onClick={() => void ops.finish(false)}>
          Cancel
        </ModAction>
      </div>
    </div>
  );
}

/** What is going on, what was said about it, and what went wrong: the lines every mod surface ends with. */
export function ProgressLines({ ops, keys }: { ops: ModOperations; keys: Keys }) {
  return (
    <>
      {ops.busy && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p role="status" className="text-muted">
            {ops.activity}
          </p>
          {ops.downloading && (
            <ModAction id={keys('cancel-download')} variant="ghost" onClick={() => void window.loadkit.mods.cancelDownload()}>
              Cancel download
            </ModAction>
          )}
        </div>
      )}
      {ops.notice && <p role="status" className="mt-2 text-[0.85em] text-muted">{ops.notice}</p>}
      {ops.error && (
        <p role="alert" className="mt-2 text-[0.85em] text-danger">
          {ops.error}
        </p>
      )}
    </>
  );
}
