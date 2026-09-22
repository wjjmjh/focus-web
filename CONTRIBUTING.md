# Contributing / release checklist

## Checks (all must pass)

```bash
npm run lint            # oxlint, zero warnings
npx tsc -b              # strict TypeScript, includes tests
npx vitest run          # unit + integration (fake-indexeddb)
npx playwright test     # local drag suite (no backend)
./scripts/acceptance.sh # two-account API suite, throwaway stack
./scripts/sync-e2e.sh   # two-context browser sync suite, throwaway stack
(cd server && go vet ./... && go test ./...)
SCALE=1 npx playwright test e2e/scale.spec.ts   # perf budgets, before releases
```

## Conventions

- Formatting: prettier defaults at print width 100; Go is gofmt.
- Merge semantics changes must update `server/testdata/merge_fixtures.json`,
  both parity suites, and `docs/INVARIANTS.md` together.
- Schema changes: append a numbered migration in `server/schema.go`
  (never edit an applied one) and bump the Dexie version in
  `src/db/database.ts` with an upgrade path.
- Wire-protocol changes bump `PROTOCOL_VERSION` (client) and the
  `protocol` field in the health payload (server) together.

## Release

1. All checks above green; scale budgets within bounds.
2. Bump the version in `package.json`, `desktop/package.json`, and
   `APP_VERSION` in `src/services/backupService.ts` (keep them equal).
3. `docker compose up -d --build` on the host; verify `/api/health`.
4. `cd desktop && npm run package` — artifacts + SHA256SUMS in
   `desktop/release/`; install the AppImage.
5. Export a workspace backup and run the restore drill from
   `docs/OPERATIONS.md` after schema-affecting releases.
