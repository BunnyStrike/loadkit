# @rig/catalog

The shared catalog contract used by the Rig API and Loadkit desktop. `domain` holds the strict authoring schemas and allowlisted public projection; `catalog-format` defines the signed read-only wire contract; `sqlite-format` validates the exact SQLite representation. These modules have no Hono, D1, auth or Worker bindings. Existing API files re-export them for compatibility.

`cache` is the Node 24/Electron client. It verifies signed manifests, size/hash/schema, monotonic accepted policy, bounded downloads and local data, then atomically promotes the pointer. It never grants executable authority. Cache reads tolerate expired policy for visibly stale browsing; invalid local state refuses refresh instead of silently resetting rollback history. Refresh accepts cancellation. SQL.js initializes lazily; Node's SQLite owns the process lock.

The Electron consumer bundles this package's Zod 4 validators (its legacy code still uses Zod 3) and resolves SQL.js 1.13.0 plus its WASM from the runtime dependency. No production trusted key or URL is provided. Tests live at the consumers: `apps/rig-api/client/catalog-cache.test.ts`, Worker delivery tests, and `apps/loadkit-desktop/src/main/signed-catalog.test.ts`. This is extraction from two real consumers, not a new backend framework.
