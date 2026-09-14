import { atom } from 'jotai';
import type { Session } from '@shared/types';

/** The signed-in user, or null. Seeded by App's getSession() bootstrap; set on login,
 *  cleared on sign-out. Not persisted here — the main process owns the token. */
export const sessionAtom = atom<Session | null>(null);
