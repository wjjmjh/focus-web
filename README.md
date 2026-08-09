# Focus

A local-first Kanban and focus-tracking app. Tasks move Backlog → Ready → Focus → Done; entering Focus starts a per-task timer automatically.

## Architecture

- **Web app**: React 19 + TypeScript + Vite + Tailwind. Task/project data lives in IndexedDB (Dexie) on the device.
- **API server** (`server/`): Go (stdlib `net/http` + pgx + AWS S3 SDK), compiled to a single static binary in a ~15 MB Alpine image. A thin same-origin boundary — `/api/files/:key` for file bytes, `/api/sync/*` for data sync; no storage credentials ever reach the browser.
- **Object storage**: SeaweedFS (Apache-2.0, S3-compatible) holds the uploaded attachment/media bytes. The server talks plain S3, so the backend can be swapped for AWS S3, Cloudflare R2, or Garage by changing `S3_ENDPOINT`. Postgres is part of the stack for relational data; setting `STORAGE_DRIVER=postgres` stores file bytes as `bytea` rows instead (small deployments only — DB blobs bloat backups and buffer whole files in memory).
- **Migration**: on boot with the S3 driver, any file bytes found in the Postgres `files` table are moved to object storage automatically.
- **Fallback**: when the storage server is unreachable, the app automatically stores files in browser storage (OPFS, or IndexedDB where OPFS is unsupported), so it still works fully offline. Files saved locally before the server existed remain readable.

## Run with Docker (recommended)

```bash
docker compose up -d --build
```

- Web app: http://localhost:8080
- Storage API: http://localhost:8080/api/health (also exposed on :3001 for dev)
- File bytes persist in the `focus-files` volume (SeaweedFS); PostgreSQL data in `focus-db`. SeaweedFS is not exposed on the host — only the API talks to it.

## Development

```bash
docker compose up -d db api   # Postgres + storage API (optional but recommended)
npm run dev                   # Vite dev server on :5199, proxies /api → :3001
```

Without the containers, the app runs fully local with browser file storage.

## Checks

```bash
npx tsc -b          # type check
npx vitest run      # unit tests
npx playwright test # e2e drag tests (Chromium)
npx vite build      # production build
```
