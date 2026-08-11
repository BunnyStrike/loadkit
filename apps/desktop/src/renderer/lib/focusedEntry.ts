import { atom } from 'jotai';
import type { AppEntry } from '@shared/types';

export const focusedEntryAtom = atom<AppEntry | null>(null);
