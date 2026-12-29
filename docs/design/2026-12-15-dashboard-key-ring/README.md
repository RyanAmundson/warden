# Dashboard rebuild: a React shell on a key ring

## Design record

December 15, 2026. Replaces the dashboard in `web/`. The visual direction is in
[`docs/design-system/dashboard/README.md`](../../../docs/design-system/dashboard/README.md);
product facts are in [`docs/design-system/product/README.md`](../../../docs/design-system/product/README.md).

### Why

Today the whole page is one HTML string. Each page switch clears the page,
fetches that page's bundle from the daemon, and replaces everything through
`innerHTML`. Nothing stays mounted, and no data is shared between pages.

### Architecture

- **Shell.** React mounts once. The rail, the ring, and the heartbeat never
  unmount; only the main area changes with the route.
- **Store.** One client store holds daemon resources keyed by request, such as
  projects, a project's runs, and its alerts. Each entry is a signal, as the
  `signals` pack requires for `web/**`. A view shows what the store already
  holds and refreshes it in the background; it never blanks.
- **Live updates.** The daemon's event stream (`/api/events`), read as an RxJS
  observable with no Subjects, marks the affected resources stale and the store
  refetches them. Heartbeats update the daemon's health.
- **Bridge hooks.** Views read signals through hooks in `web/bridges/` built on
  `useSyncExternalStore`, as the `declarative-ui` pack requires. No effect
  subscribes or sets state.
- **No JSX.** Warden lints `web/*.js` with a parser that has no JSX, so views
  call `React.createElement` through a short alias. Every guardrail that covers
  `web/**/*.js` keeps covering the new code.
- **Build.** Rolldown bundles `web/main.js` with React into `web-dist/app.js`,
  beside the existing `web-dist/heartbeat.js`. The daemon serves the bundle and
  sends `web/index.html` for every page route.

### Pages

Every current page moves into the shell: overview (the ring), projects,
project status, checks, runs, run receipt, failures, violations, rule strength,
packs and policy, pack catalog, rule catalog, determinism, tamper,
configuration, and about. The daemon's existing API stays; new endpoints are
added only where a view needs data that no endpoint returns.

### Order of work

1. Store, bridge hooks, event stream, and the shell with the ring.
2. Project status, runs, and run receipt.
3. Failures, violations, determinism, and tamper.
4. Policy pages: checks, packs, rule strength, configuration, and catalogs.
5. Delete the old renderer and its assets from `web/` and `daemon-web.ts`.
6. Browser verification, independent UI QA, and the Impeccable finish review.
