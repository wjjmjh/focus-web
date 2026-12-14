/**
 * Surgical recovery contract (autonomous revision). A push the server
 * rejects as invalid must not take innocent co-batched work down with the
 * poison, and must not park anything for the user to triage: when the 400
 * response names the invalid change indices, only the rows behind those
 * changes (widened to their whole transaction groups - C02) move to the
 * local recovery archive, and everything else is pushed again in the same
 * flush. A response that names nothing (an older server) archives the
 * whole request - the queue never wedges either way.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../sync";
import { db } from "../../db/database";
import { createProject } from "../projectService";
import { setActiveUser, setOnEnqueued } from "../sync/outbox";
import { flush, setOnConflicts, setOnQuarantine, setServerAvailable } from "../sync/dispatch";
import type { Change } from "../sync/types";

const reply = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
const reject400 = (value: unknown) => new Response(JSON.stringify(value), { status: 400 });

beforeEach(async () => {
  setServerAvailable(false);
  setOnEnqueued(() => {});
  setOnConflicts(() => {});
  setOnQuarantine(() => {});
  localStorage.setItem("focus:no-sync", "1");
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  setActiveUser("review-user");
});
afterEach(() => {
  setServerAvailable(false);
  setOnQuarantine(undefined);
  vi.unstubAllGlobals();
});

it("archives only the rows of server-named invalid changes and retries the rest", async () => {
  const poisoned = await createProject("poisoned");
  const innocent = await createProject("innocent");
  const sent: Change[][] = [];
  const recovered: number[] = [];
  setOnQuarantine((count) => recovered.push(count));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, options: { body: string }) => {
      const { changes } = JSON.parse(options.body) as { changes: Change[] };
      sent.push(changes);
      if (sent.length === 1) {
        return reject400({
          error: "invalid projects change: project name invalid",
          code: "invalid_change",
          indices: [changes.findIndex((c) => c.key === poisoned.id)],
        });
      }
      return reply({
        applied: changes.map((c) => ({ table: c.table, key: c.key, version: 1 })),
        conflicts: [],
        merged: [],
      });
    }),
  );
  setServerAvailable(true);
  await flush();

  // The same flush retried without the poison and delivered the innocent row.
  expect(sent.length).toBe(2);
  expect(sent[1].map((c) => c.key)).toEqual([innocent.id]);
  expect(recovered).toEqual([1]);
  // Nothing remains queued or parked: the poison moved to the archive.
  expect(await db._outbox.toArray()).toEqual([]);
  const recovery = await db._recovery.toArray();
  expect(recovery).toHaveLength(1);
  expect(recovery[0].kind).toBe("refused");
  expect(recovery[0].changes.map((c) => c.key)).toEqual([poisoned.id]);
});

it("widens the archive to the poisoned row's whole transaction group (C02)", async () => {
  // Two records written in ONE transaction share a groupId and must travel
  // (and be archived) together; a third record in its own group survives.
  let groupedA = "";
  let groupedB = "";
  await db.transaction("rw", db.projects, async () => {
    groupedA = crypto.randomUUID();
    groupedB = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.projects.put({ id: groupedA, name: "grouped a", createdAt: now, updatedAt: now });
    await db.projects.put({ id: groupedB, name: "grouped b", createdAt: now, updatedAt: now });
  });
  const solo = await createProject("solo");
  const sent: Change[][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, options: { body: string }) => {
      const { changes } = JSON.parse(options.body) as { changes: Change[] };
      sent.push(changes);
      if (sent.length === 1) {
        return reject400({
          error: "invalid projects change: project name invalid",
          code: "invalid_change",
          indices: [changes.findIndex((c) => c.key === groupedA)],
        });
      }
      return reply({
        applied: changes.map((c) => ({ table: c.table, key: c.key, version: 1 })),
        conflicts: [],
        merged: [],
      });
    }),
  );
  setServerAvailable(true);
  await flush();

  expect(sent.length).toBe(2);
  expect(sent[1].map((c) => c.key)).toEqual([solo.id]);
  expect(await db._outbox.toArray()).toEqual([]);
  const recovery = await db._recovery.toArray();
  expect(recovery).toHaveLength(1);
  expect(recovery[0].changes.map((c) => c.key).sort()).toEqual([groupedA, groupedB].sort());
});

it("archives the whole push when the server names no indices", async () => {
  const a = await createProject("one");
  const b = await createProject("two");
  const sent: Change[][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, options: { body: string }) => {
      sent.push((JSON.parse(options.body) as { changes: Change[] }).changes);
      return reject400({ error: "invalid change", code: "invalid_change" });
    }),
  );
  setServerAvailable(true);
  await flush();

  expect(sent.length).toBe(1);
  expect(await db._outbox.toArray()).toEqual([]);
  const recovery = await db._recovery.toArray();
  expect(recovery).toHaveLength(1);
  expect(recovery[0].changes.map((c) => c.key).sort()).toEqual([a.id, b.id].sort());
});
