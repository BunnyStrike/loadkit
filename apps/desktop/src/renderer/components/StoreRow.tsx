import { useEffect, useRef, useState, type ReactNode } from 'react';
import { getCurrentFocusKey, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { StatusChip, type StatusTone } from '@novalite/rig-ui';
import { ACCOUNT_BACK_FOCUS_KEY } from '../lib/focusKeys';
import { FocusButton } from './FocusButton';
import { StoreActionsSheet, type StoreAction } from './StoreActionsSheet';

export type { StoreAction };
export type StoreId = 'steam' | 'epic' | 'gog' | 'battlenet';
export type StoreButton = { label: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'danger'; busy?: boolean };

const LOGO: Record<StoreId, { letter: string; cls: string }> = {
  steam: { letter: 'S', cls: 'bg-[#1b2838] text-[#c7d5e0]' },
  epic: { letter: 'E', cls: 'bg-[#2a2a2a] text-white' },
  gog: { letter: 'G', cls: 'bg-[#5a2a7a] text-white' },
  battlenet: { letter: 'B', cls: 'bg-[#0e3a5f] text-[#9fd3ff]' },
};

/** Focus keys a store row owns, derived from its focusKey so flows can hand focus back to them. */
export const storeKeys = (focusKey: string) => ({ primary: `${focusKey}-primary`, more: `${focusKey}-more` });

/** Where focus should land after a store's state changes: its primary, else its "⋯", else Back. */
export function storeFocusTarget(focusKey: string, hasPrimary: boolean, hasActions: boolean): string {
  const keys = storeKeys(focusKey);
  return hasPrimary ? keys.primary : hasActions ? keys.more : ACCOUNT_BACK_FOCUS_KEY;
}

export type StoreRowProps = {
  store: StoreId;
  label: string;
  statusLine: string;
  chip: { tone: StatusTone; label: string };
  primary?: StoreButton;
  /** A second inline button, used only while a sign-in or removal is waiting on the user (Cancel, Keep). */
  alt?: StoreButton;
  actions: StoreAction[];
  focusKey: string;
  /** A short problem or progress sentence shown under the row. */
  note?: string;
  /** Like `note`, but announced as an alert. */
  alert?: string;
  /** Longer explanations shown at the top of the "⋯" sheet. */
  notes?: string[];
  busy?: boolean;
  /** Take focus to the primary the first time it exists, if nothing else has been focused yet. */
  autoFocusPrimary?: boolean;
  children?: ReactNode;
};

export function StoreRow({ store, label, statusLine, chip, primary, alt, actions, focusKey, note, alert, notes, busy, autoFocusPrimary, children }: StoreRowProps) {
  const [open, setOpen] = useState(false);
  const keys = storeKeys(focusKey);
  const logo = LOGO[store];
  // Adjust state during render: a background change can empty the actions while the sheet is open.
  if (open && actions.length === 0) setOpen(false);
  const sheetShown = useRef(false);
  const fallbackFocus = storeFocusTarget(focusKey, !!primary, actions.length > 0);
  useEffect(() => {
    if (sheetShown.current && actions.length === 0) setFocus(fallbackFocus);
    sheetShown.current = open && actions.length > 0;
  });
  const close = () => { setOpen(false); setFocus(keys.more); };
  const autoFocused = useRef(false);
  const hasPrimary = !!primary;
  useEffect(() => {
    if (!autoFocusPrimary || autoFocused.current || !hasPrimary) return;
    autoFocused.current = true;
    const current = getCurrentFocusKey();
    if (!current || current === 'SN:ROOT' || current === 'account-root' || current === ACCOUNT_BACK_FOCUS_KEY) setFocus(keys.primary);
  }, [autoFocusPrimary, hasPrimary, keys.primary]);
  return (
    <section aria-label={`${label} connection`} aria-busy={!!busy} className="flex flex-col gap-2 border-b border-line px-4 py-3.5 last:border-b-0">
      <div className="flex flex-wrap items-center gap-3">
        <span aria-hidden="true" className={`flex size-[2.6em] shrink-0 items-center justify-center rounded-sm2 font-display text-[1.1em] font-bold ${logo.cls}`}>{logo.letter}</span>
        <div className="min-w-0 flex-1 basis-[12em] break-words">
          <h3 className="font-display text-[1.05em] font-semibold text-fg">{label}</h3>
          <p className="text-[0.85em] text-muted">{statusLine}</p>
        </div>
        <StatusChip tone={chip.tone}>{chip.label}</StatusChip>
        {primary && (
          <FocusButton testId={`${focusKey}-primary`} focusKey={keys.primary} variant={primary.variant ?? 'primary'}
            ariaDisabled={primary.busy} onPress={primary.onPress}>{primary.label}</FocusButton>
        )}
        {alt && <FocusButton testId={`${focusKey}-alt`} focusKey={`${focusKey}-alt`} variant={alt.variant ?? 'secondary'} onPress={alt.onPress}>{alt.label}</FocusButton>}
        {actions.length > 0 && (
          <FocusButton testId={`${focusKey}-more`} focusKey={keys.more} variant="ghost" ariaLabel={`${label} options`} expanded={open}
            onPress={() => setOpen(true)}>⋯</FocusButton>
        )}
      </div>
      {note && <p role="status" className="text-[0.82em] text-muted">{note}</p>}
      {alert && <p role="alert" className="text-[0.82em] text-muted">{alert}</p>}
      {children}
      {open && actions.length > 0 && <StoreActionsSheet label={label} baseKey={focusKey} notes={notes}
        actions={actions.map((a) => ({ ...a, onPress: () => { close(); a.onPress(); } }))} onClose={close} />}
    </section>
  );
}
