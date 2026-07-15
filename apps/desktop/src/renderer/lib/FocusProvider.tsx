import { FocusContext } from '@noriginmedia/norigin-spatial-navigation';
import type { ComponentType, ReactNode } from 'react';

// FocusContext.Provider is a valid runtime component; the cast is a type-only
// workaround for a benign monorepo @types/react 18-vs-19 hoisting mismatch
// (Norigin declares no @types/react peer, so resolution lands on the hoisted v19
// types → TS2786). See task-9 review. Use this everywhere instead of casting inline.
export const FocusProvider = FocusContext.Provider as unknown as ComponentType<{
  value: string;
  children: ReactNode;
}>;
