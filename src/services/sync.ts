import type { DBCore, DBCoreMutateRequest, Middleware } from "dexie";
import { db } from "../db/database";

/**
 * Sync engine: IndexedDB is the fast local replica, PostgreSQL (behind the
 * API) is the durable system of record.
 *
 *  - A Dexie DBCore middleware records every committed local mutation into a
 *    persistent outbox (localStorage), which is pushed to the server.
 *  - On boot, pending outbox entries are pushed first, then the server
 *    snapshot replaces the local replica (so deletions and edits made from
 *    other browsers propagate).
 *  - First boot against an empty server seeds it from the local workspace.
 *  - Without a reachable server the app stays fully local — no behavior
 *    change, the outbox simply waits.
 */

const SYNCED_TABLES = [
  "projects",
  "tasks",
  "tags",
  "focusSessions",
  "taskActivities",
  "attachments",
  "settings",
] as const;
const SYNCED = new Set<string>(SYNCED_TABLES);

const OUTBOX_KEY = "focus:outbox";
const NO_SYNC_KEY = "focus:no-sync";
const RETRY_MS = 30_000;
const PUSH_BATCH = 500;

interface Change {
  table: string;
  op: "put" | "delete" | "clear";
  key?: string;
  data?: unknown;
}

let serverAvailable = false;
let applyingRemote = false;
let flushing = false;
let retryTimer: number | undefined;

function syncDisabled(): boolean {
  try {
    return localStorage.getItem(NO_SYNC_KEY) === "1";
  } catch {
    return true;
  }
}

function loadOutbox(): Change[] {
  try {
    return JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? "[]") as Change[];
  } catch {
    return [];
  }
}

const outbox: Change[] = loadOutbox();

function saveOutbox(): void {
  try {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox));
  } catch {
    // Quota/read-only storage: sync degrades, local data is unaffected.
  }
}

function enqueue(changes: Change[]): void {
  outbox.push(...changes);
  saveOutbox();
  void flush();
}

async function flush(): Promise<void> {
  if (flushing || !serverAvailable || outbox.length === 0) return;
  flushing = true;
  try {
    while (outbox.length > 0) {
      const batch = outbox.slice(0, PUSH_BATCH);
      const res = await fetch("/api/sync/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ changes: batch }),
      });
      if (!res.ok) throw new Error(`push failed: ${res.status}`);
      outbox.splice(0, batch.length);
      saveOutbox();
    }
  } catch {
    if (retryTimer === undefined) {
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        void flush();
      }, RETRY_MS);
    }
  } finally {
    flushing = false;
  }
}

/* ------------------------------------------------- outbox middleware */

/** Changes per native transaction, flushed to the outbox on commit. */
const txChanges = new WeakMap<object, Change[]>();

function recordOnCommit(trans: object, changes: Change[]): void {
  let list = txChanges.get(trans);
  if (!list) {
    list = [];
    txChanges.set(trans, list);
    (trans as IDBTransaction).addEventListener?.("complete", () => {
      const committed = txChanges.get(trans);
      if (committed && committed.length > 0) enqueue(committed);
    });
  }
  list.push(...changes);
}

function changesFor(table: string, keyPath: string, req: DBCoreMutateRequest): Change[] {
  if (req.type === "add" || req.type === "put") {
    return req.values.map((v) => ({
      table,
      op: "put" as const,
      key: String((v as Record<string, unknown>)[keyPath]),
      data: v,
    }));
  }
  if (req.type === "delete") {
    return req.keys.map((k) => ({ table, op: "delete" as const, key: String(k) }));
  }
  // deleteRange — only ever used as table.clear() in this app.
  return [{ table, op: "clear" }];
}

const outboxMiddleware: Middleware<DBCore> = {
  stack: "dbcore",
  name: "sync-outbox",
  create(down) {
    return {
      ...down,
      table(name) {
        const table = down.table(name);
        if (!SYNCED.has(name)) return table;
        const keyPath = table.schema.primaryKey.keyPath as string;
        return {
          ...table,
          mutate(req) {
            return table.mutate(req).then((res) => {
              if (!applyingRemote && !syncDisabled()) {
                recordOnCommit(req.trans, changesFor(name, keyPath, req));
              }
              return res;
            });
          },
        };
      },
    };
  },
};

db.use(outboxMiddleware);

/* ------------------------------------------------------ boot sequence */

interface Snapshot {
  tables: Record<string, unknown[]>;
}

async function localHasData(): Promise<boolean> {
  for (const name of ["projects", "tasks"]) {
    if ((await db.table(name).count()) > 0) return true;
  }
  return false;
}

async function seedServerFromLocal(): Promise<void> {
  const changes: Change[] = [];
  for (const name of SYNCED_TABLES) {
    const keyPath = name === "settings" ? "key" : "id";
    const rows = (await db.table(name).toArray()) as Record<string, unknown>[];
    for (const row of rows) {
      changes.push({ table: name, op: "put", key: String(row[keyPath]), data: row });
    }
  }
  enqueue(changes);
  await flush();
}

async function replaceLocalFromSnapshot(snapshot: Snapshot): Promise<void> {
  applyingRemote = true;
  try {
    await db.transaction(
      "rw",
      SYNCED_TABLES.map((n) => db.table(n)),
      async () => {
        for (const name of SYNCED_TABLES) {
          const rows = snapshot.tables[name] ?? [];
          await db.table(name).clear();
          if (rows.length > 0) await db.table(name).bulkAdd(rows);
        }
      },
    );
  } finally {
    applyingRemote = false;
  }
}

export type SyncStatus = "ok" | "offline" | "disabled";

/**
 * Runs before first render. The backend is required: "offline" blocks the
 * app with a server-unreachable screen. "disabled" is a test-only escape
 * hatch (e2e sets the no-sync flag so tests never touch real data).
 */
export async function initSync(): Promise<SyncStatus> {
  if (syncDisabled()) return "disabled";
  try {
    const res = await fetch("/api/health", { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return "offline";
    const health = (await res.json()) as { sync?: boolean };
    if (!health.sync) return "offline";
    serverAvailable = true;
  } catch {
    return "offline";
  }

  try {
    // Changes queued while the server was down go up before pulling.
    await flush();

    const res = await fetch("/api/sync/snapshot");
    if (!res.ok) return "offline";
    const snapshot = (await res.json()) as Snapshot;
    const serverEmpty = SYNCED_TABLES.every((n) => (snapshot.tables[n] ?? []).length === 0);

    if (serverEmpty) {
      if (await localHasData()) await seedServerFromLocal();
      return "ok";
    }
    await replaceLocalFromSnapshot(snapshot);
    return "ok";
  } catch (err) {
    console.error("[focus-sync] initial sync failed:", err);
    return "offline";
  }
}
