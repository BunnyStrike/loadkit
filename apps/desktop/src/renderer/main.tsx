import './styles/globals.css';
import { createRoot } from 'react-dom/client';
import { Provider, createStore } from 'jotai';
import { App } from './App';
import { loadFlagsInto } from './lib/flags';
import { loadTelemetryInto } from './lib/telemetry';

// An EXPLICIT store, rather than letting <Provider> create one internally: flags are seeded from
// the main process before first paint, and there is no way to reach a store you cannot name.
const store = createStore();

// Deliberately not awaited. Flags default to empty (every feature off), so a slow or failed IPC
// round-trip delays a feature appearing - it never delays the app starting.
//
// Guarded like every other call site (screens/Detail.tsx, input/useInput.ts): window.loadkit is
// undefined if the preload failed to run, and reading .flags off it at module top level would
// throw before the first render - a blank window instead of a degraded one.
if (window.loadkit) void loadFlagsInto(store, window.loadkit.flags);

// Same discipline, same fail-closed default (telemetryAtom already reads `decided: true,
// enabled: false` until this resolves) - a slow or missing IPC never blocks first paint, and
// never shows the first-run screen or sends anything either.
if (window.loadkit?.telemetry) void loadTelemetryInto(store, window.loadkit.telemetry);

createRoot(document.getElementById('root')!).render(
  <Provider store={store}><App /></Provider>,
);
