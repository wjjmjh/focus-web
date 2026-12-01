# Focus

A self-hosted Kanban and focus-tracking app with a server-backed sync
model. Tasks move Backlog → Ready → Focus → Done; entering Focus starts a
per-task timer automatically.

**Operating model, precisely:** your server (Postgres + object storage
behind a Go API) is the system of record. Each device keeps a fast
IndexedDB replica and an on-device outbox, so *edits* survive a network
drop and flush on reconnect - but *startup* requires the backend
(authentication and the first pull come from it). Offline-first startup is
a deliberate non-goal for now. What "saved" means: committed locally the
moment you act (the sync chip counts anything not yet acknowledged), and
durable once the chip shows Synced.

## Architecture

Deep dive on data flow and conflict handling: [docs/SYNC.md](docs/SYNC.md).

Multi-user: accounts with cookie sessions (bcrypt), per-user workspaces.
Rows are versioned server-side; pushes are compare-and-set so concurrent
edits from another device conflict instead of silently clobbering (the
stale write is dropped and the client re-pulls). Deletes tombstone, so a
late edit can never resurrect a row. Signed-in clients hold an SSE stream
(`/api/sync/events`) and apply each other's changes live. The first
account ever registered adopts any pre-auth records.

- **Web app**: React 19 + TypeScript + Vite + Tailwind. Task/project data lives in IndexedDB (Dexie) on the device.
- **API server** (`server/`): Go (stdlib `net/http` + pgx + AWS S3 SDK), compiled to a single static binary in a ~15 MB Alpine image. A thin same-origin boundary - `/api/files/:key` for file bytes, `/api/sync/*` for data sync; no storage credentials ever reach the browser.
- **Object storage**: SeaweedFS (Apache-2.0, S3-compatible) holds the uploaded attachment/media bytes. The server talks plain S3, so the backend can be swapped for AWS S3, Cloudflare R2, or Garage by changing `S3_ENDPOINT`. Postgres is part of the stack for relational data; setting `STORAGE_DRIVER=postgres` stores file bytes as `bytea` rows instead (small deployments only - DB blobs bloat backups and buffer whole files in memory).
- **Migration**: on boot with the S3 driver, any file bytes found in the Postgres `files` table are moved to object storage automatically.
- **The backend is required.** There is no browser-storage fallback: when the stack is unreachable the app shows a server-unreachable screen with a retry. IndexedDB remains only as the local reactive replica of the Postgres data.

## Run with Docker (recommended)

```bash
docker compose up -d --build
```

- Web app: http://localhost:8080
- Storage API: http://localhost:8080/api/health (also exposed on :3001 for dev)
- File bytes persist in the `focus-files` volume (SeaweedFS); PostgreSQL data in `focus-db`. SeaweedFS is not exposed on the host - only the API talks to it.

## Development

```bash
npm ci                                  # once
docker compose up -d db seaweedfs api   # the API needs Postgres AND SeaweedFS
npm run dev -- --port 5199              # Vite dev server, proxies /api → :3001
```

Checks: `npm run lint`, `npx tsc -b`, `npx vitest run`, `npx playwright
test` (local drag suite), `./scripts/acceptance.sh` and
`./scripts/sync-e2e.sh` (full-stack suites in throwaway containers),
`cd server && go test ./...`. Operations, backups and recovery:
[docs/OPERATIONS.md](docs/OPERATIONS.md).

## Linux desktop app

The `desktop/` directory wraps the built web app in an Electron shell: an
internal loopback server hosts the bundle and proxies `/api` to the local
backend stack (`:3001`). Like the web app, it requires the backend - if the
stack is down it shows the server-unreachable screen until you retry.

```bash
npx vite build                       # build the web bundle first
cd desktop
npm install
npm run start                        # run unpackaged
npm run package                      # release/Focus-<v>.AppImage + .deb
```

Installed launcher (user-level, no sudo): the AppImage lives at
`~/.local/opt/focus/Focus.AppImage` with a desktop entry ("Focus" in the
app grid). The .deb installs system-wide via `sudo dpkg -i`.

## Checks

```bash
npx tsc -b          # type check
npx vitest run      # unit tests
npx playwright test # e2e drag tests (Chromium)
npx vite build      # production build
```
