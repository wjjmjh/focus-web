import { afterEach, beforeEach, expect, it, vi } from "vitest";
// Installs the sync middleware on db for this test file.
import "../sync";
import { db } from "../../db/database";
import { createProject } from "../projectService";
import { createTask, updateTask } from "../taskService";
import {
  clearPendingChanges,
  markServerOrigin,
  setActiveGeneration,
  setActiveUser,
  setOnEnqueued,
} from "../sync/outbox";
import { flush, setOnConflicts, setServerAvailable } from "../sync/dispatch";
import {
  applyRemoteChanges,
  replaceLocalFromSnapshot,
  saveCursor,
  saveGeneration,
  scheduleCatchUp,
} from "../sync/remote";

/**
 * Systematic delayed-delivery orderings (round-5 feedback): the variable is
 * EVENT ORDER, not whether each operation succeeds in isolation. These
 * complement the adopted probe suites (rounds 3–5) which cover: lost merge
 * + later edit, lost merge + deletion, lost merge + newer update, stale
 * snapshot after adoption, and cross-tab generation adoption.
 */

const reply = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });

beforeEach(async () => {
  setServerAvailable(false);
  setOnEnqueued(() => {});
  setOnConflicts(() => {});
  localStorage.setItem("focus:no-sync", "1");
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  setActiveUser("review-user");
  setActiveGeneration(1);
  saveGeneration("review-user", 1);
});
afterEach(() => {
  setServerAvailable(false);
  vi.unstubAllGlobals();
});

it("an ORDINARY applied ack delayed past a newer remote update must not regress the row", async () => {
  const p = await createProject("parent");
  const t = await createTask(p.id, "task");
  await clearPendingChanges();
  await updateTask(t.id, { title: "local edit" });
  let pushes = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown) => {
      if (!String(url).includes("/push")) return reply({ generation: 1, cursor: 30, changes: [] });
      if (++pushes === 1) throw new Error("applied at v1; response lost");
      // The replayed receipt: a plain applied ack, version 1.
      return reply({ applied: [{ table: "tasks", key: t.id, version: 1 }], conflicts: [], merged: [] });
    }),
  );
  setServerAvailable(true);
  await flush(); // response lost; operation stays frozen
  // Two newer remote updates arrive while the operation is pending; the
  // cursor passes both.
  const base = await db.tasks.get(t.id);
  await applyRemoteChanges([
    { table: "tasks", op: "put", key: t.id, data: { ...base, title: "remote v2", _v: 2 } },
    { table: "tasks", op: "put", key: t.id, data: { ...base, title: "remote v3", _v: 3 } },
  ]);
  saveCursor("review-user", 30);
  await flush(); // replay: applied v1 must NOT undo the shadowed v3
  expect((await db.tasks.get(t.id))?.title).toBe("remote v3");
  expect(await db._outbox.count()).toBe(0);
  expect(await db._shadow.count()).toBe(0); // reconciled, not leaked
});

it("a delete arriving between commit and retry wins over the delayed applied ack", async () => {
  const p = await createProject("parent");
  const t = await createTask(p.id, "task");
  await clearPendingChanges();
  await updateTask(t.id, { title: "doomed edit" });
  let pushes = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown) => {
      if (!String(url).includes("/push")) return reply({ generation: 1, cursor: 40, changes: [] });
      if (++pushes === 1) throw new Error("applied; response lost");
      return reply({ applied: [{ table: "tasks", key: t.id, version: 2 }], conflicts: [], merged: [] });
    }),
  );
  setServerAvailable(true);
  await flush();
  await applyRemoteChanges([{ table: "tasks", op: "delete", key: t.id }]);
  saveCursor("review-user", 40);
  await flush();
  expect(await db.tasks.get(t.id)).toBeUndefined();
});

/**
 * Parameterized delayed-receipt matrix (round-6 feedback): delivery path ×
 * receipt kind × later event. Every cell must converge to current server
 * truth; the frozen operation's historical receipt can never finalize the
 * replica behind state the cursor already passed.
 */
for (const delivery of ["delta", "snapshot"] as const) {
  for (const receipt of ["applied", "merged"] as const) {
    for (const laterEvent of ["update", "delete"] as const) {
      it(`matrix: lost ${receipt} ack · newer ${laterEvent} via ${delivery} · retry converges`, async () => {
        const p = await createProject("parent");
        const t = await createTask(p.id, "task");
        await clearPendingChanges();
        // The row was acknowledged server-side before (as in real life
        // after its create synced): snapshot ABSENCE of it then means the
        // server deleted it, not "never pushed".
        await db.transaction("rw", [db.tasks], async (trans) => {
          markServerOrigin(trans);
          const row = (await db.tasks.get(t.id))!;
          await db.tasks.put({ ...row, _v: 1 } as typeof row);
        });
        await updateTask(t.id, { title: "local edit" });
        const base = await db.tasks.get(t.id);
        let pushes = 0;
        vi.stubGlobal(
          "fetch",
          vi.fn(async (url: unknown) => {
            if (!String(url).includes("/push")) {
              return reply({ generation: 1, cursor: 50, changes: [] });
            }
            if (++pushes === 1) throw new Error("committed; response lost");
            return receipt === "applied"
              ? reply({ applied: [{ table: "tasks", key: t.id, version: 3 }], conflicts: [], merged: [] })
              : reply({
                  applied: [],
                  conflicts: [],
                  merged: [
                    { table: "tasks", key: t.id, version: 3, data: { ...base, priority: "high", _v: 3 } },
                  ],
                });
          }),
        );
        setServerAvailable(true);
        await flush(); // response lost; request frozen

        // Newer authoritative state arrives while the operation is pending.
        if (delivery === "delta") {
          await applyRemoteChanges(
            laterEvent === "update"
              ? [{ table: "tasks", op: "put", key: t.id, data: { ...base, priority: "low", _v: 4 } }]
              : [{ table: "tasks", op: "delete", key: t.id }],
          );
        } else {
          await replaceLocalFromSnapshot({
            cursor: 50,
            generation: 1,
            tables: {
              projects: [p],
              tasks: laterEvent === "update" ? [{ ...base, priority: "low", _v: 4 }] : [],
            },
          } as Parameters<typeof replaceLocalFromSnapshot>[0]);
        }
        saveCursor("review-user", 50);

        await flush(); // historical receipt arrives

        const row = await db.tasks.get(t.id);
        if (laterEvent === "update") {
          expect(row?.priority).toBe("low");
        } else {
          expect(row).toBeUndefined();
        }
        expect(await db._shadow.count()).toBe(0); // reconciled, never leaked
      });
    }
  }
}

/**
 * Operation-lifecycle cells (round-7 feedback): first creation is not
 * interchangeable with an established-row update. The evidence that
 * separates the two snapshot-absence outcomes is whether the creation was
 * ever SENT (in the frozen request), not its base version alone.
 */
it("lifecycle: a NEVER-SENT creation absent from a snapshot survives and then syncs", async () => {
  // Server unreachable: the create is queued but no request is frozen.
  const p = await createProject("offline creation");
  const sent: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, options?: { body?: string }) => {
      if (String(url).includes("/push")) {
        sent.push(JSON.parse(options!.body!));
        return reply({
          applied: [{ table: "projects", key: p.id, version: 1 }],
          conflicts: [],
          merged: [],
        });
      }
      return reply({ generation: 1, cursor: 60, changes: [] });
    }),
  );
  // A snapshot (that predates this unsent work reaching the server)
  // naturally omits the project — genuinely new offline work must neither
  // disappear nor be marked as deleted.
  await replaceLocalFromSnapshot({
    cursor: 60,
    generation: 1,
    tables: {},
  } as Parameters<typeof replaceLocalFromSnapshot>[0]);
  saveCursor("review-user", 60);
  expect(await db.projects.get(p.id)).toBeDefined();
  expect(await db._shadow.count()).toBe(0);

  setServerAvailable(true);
  await flush();
  expect(sent).toHaveLength(1);
  expect((await db.projects.get(p.id))?.name).toBe("offline creation");
  expect(await db._outbox.count()).toBe(0);
});

it("lifecycle: a replayed delete with a real tombstone version also stays deleted", async () => {
  const p = await createProject("parent");
  const t = await createTask(p.id, "task");
  await clearPendingChanges();
  await db.tasks.delete(t.id);
  await applyRemoteChanges([{ table: "tasks", op: "put", key: t.id, data: { ...t, _v: 4 } }]);
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      if (++calls === 1) throw new Error("delete committed; response lost");
      // The upgraded server replays deletions with the tombstone version.
      return reply({ applied: [{ table: "tasks", key: t.id, version: 5 }], conflicts: [], merged: [] });
    }),
  );
  setServerAvailable(true);
  await flush();
  await flush();
  expect(await db.tasks.get(t.id)).toBeUndefined();
  expect(await db._shadow.count()).toBe(0);
});

/**
 * Round-8 acceptance grid: creation outcome (never committed vs committed,
 * response lost) × event order (catch-up before acknowledgement is pinned
 * by the adopted Y01/X01 probes; the cells here pin acknowledgement BEFORE
 * catch-up). In every cell, cursor advancement preserves what eventual
 * reconciliation needs, and the replica converges to server truth.
 */
for (const outcome of ["never-committed", "committed-lost"] as const) {
  it(`lifecycle: ${outcome} creation · snapshot absence · ACK first, catch-up after · converges live`, async () => {
    const p = await createProject("raced creation");
    let pushes = 0;
    const catchUpChanges: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        if (String(url).includes("/push")) {
          if (++pushes === 1) {
            throw new Error(
              outcome === "never-committed"
                ? "request lost before the server"
                : "committed at v1; response lost",
            );
          }
          // Fresh apply and replayed receipt share this shape.
          return reply({
            applied: [{ table: "projects", key: p.id, version: 1 }],
            conflicts: [],
            merged: [],
          });
        }
        return reply({ generation: 1, cursor: 45, changes: catchUpChanges.splice(0) });
      }),
    );
    setServerAvailable(true);
    await flush(); // attempt 1 fails either way

    // A snapshot at cursor 30 predates the (eventual) creation: absent.
    await replaceLocalFromSnapshot({
      cursor: 30,
      generation: 1,
      tables: {},
    } as Parameters<typeof replaceLocalFromSnapshot>[0]);
    saveCursor("review-user", 30);

    // Acknowledgement arrives FIRST: the observation shadow resolves the
    // ambiguity toward absence for now.
    await flush();
    expect(await db.projects.get(p.id)).toBeUndefined();
    expect(await db._outbox.count()).toBe(0);

    // The creation is live server-side (fresh apply or original commit)
    // with a sequence beyond the snapshot boundary: the next delta carries
    // it, and with no pending intent left it applies directly.
    catchUpChanges.push({
      table: "projects",
      op: "put",
      key: p.id,
      data: { ...p, _v: 1 },
    });
    await scheduleCatchUp();
    expect((await db.projects.get(p.id))?.name).toBe("raced creation");
    expect(await db._shadow.count()).toBe(0);
  });
}
