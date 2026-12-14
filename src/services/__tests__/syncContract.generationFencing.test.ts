/**
 * Round-3 review probes (UPDATE-TECHNICAL-REVIEW-ROUND-3 T01/T02), adopted
 * as permanent regressions; T01 revised for the autonomous engine:
 *  - T01 (revised): at a restore transition, old-generation queued work is
 *    rebased INSIDE the snapshot transaction - fresh base versions read
 *    from the snapshot itself, the replaced state archived for recovery -
 *    and replayed under the new generation. The original hazard (blind
 *    relabelling against unknown state) stays guarded: the rebase never
 *    happens outside the transaction that delivered the new state.
 *  - T02: a version-only replay ack (lost merge response) must not let a
 *    later local edit overwrite remotely merged fields - the client keeps
 *    the stale base so the server merges, instead of adopting a version
 *    jump it cannot account for.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../sync";
import { db } from "../../db/database";
import { createProject } from "../projectService";
import { createTask, updateTask } from "../taskService";
import { clearPendingChanges, setActiveUser, setOnEnqueued } from "../sync/outbox";
import { flush, setServerAvailable, setOnConflicts } from "../sync/dispatch";
import { scheduleCatchUp, saveCursor, saveGeneration } from "../sync/remote";
import type { Change } from "../sync/types";

const reply = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
beforeEach(async () => {
  setServerAvailable(false);
  setOnEnqueued(() => {});
  setOnConflicts(() => {});
  localStorage.setItem("focus:no-sync", "1");
  await Promise.all(db.tables.map(t => t.clear()));
  localStorage.clear();
  setActiveUser("review-user");
});
afterEach(() => { setServerAvailable(false); vi.unstubAllGlobals(); });

it("round3 revised: old-generation pending writes replay rebased under the new generation", async () => {
  saveCursor("review-user", 10);
  saveGeneration("review-user", 1);
  const p = await createProject("stale pre-restore project");
  const pushes: { generation: number; changes: Change[] }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url, options) => {
    if (String(url).includes("/push")) {
      pushes.push(JSON.parse(options.body));
      return reply({ applied: [{ table: "projects", key: p.id, version: 1 }], conflicts: [], merged: [] });
    }
    if (String(url).includes("/changes")) return reply({generation: 2, cursor: 20, changes: []});
    return reply({generation: 2, cursor: 20, tables: {}});
  }));
  await scheduleCatchUp();
  setServerAvailable(true);
  await flush();
  console.log("STALE_GENERATION_REPLAY", JSON.stringify(pushes));
  // Exactly one replay, under the NEW generation, rebased to the snapshot:
  // the record is absent from the restored workspace, so it replays as a
  // creation (baseVersion 0) instead of carrying a stale version.
  expect(pushes).toHaveLength(1);
  expect(pushes[0].generation).toBe(2);
  expect(pushes[0].changes[0].key).toBe(p.id);
  expect(pushes[0].changes[0].baseVersion).toBe(0);
  // The local replica keeps the replayed work visible (C03).
  expect((await db.projects.get(p.id))?.name).toBe("stale pre-restore project");
  // The paper trail exists and nothing was parked for triage.
  const recovery = await db._recovery.toArray();
  expect(recovery).toHaveLength(1);
  expect(recovery[0].kind).toBe("restore-replay");
  expect(recovery[0].changes).toHaveLength(1);
  expect((await db._outbox.toArray()).filter((r) => r.quarantined)).toEqual([]);
});

it("round3: lost merge acknowledgement must preserve remote fields on retry", async () => {
  const p = await createProject("parent");
  const t = await createTask(p.id, "initial");
  await clearPendingChanges();
  await updateTask(t.id, {title: "first edit"});
  let calls = 0;
  let serverPriority = "high";
  vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
    const c = JSON.parse(options.body).changes[0] as Change;
    calls++;
    if (calls === 1) throw new Error("merge committed at v3; response lost");
    if (calls === 2) return reply({applied: [{table: "tasks", key: t.id, version: 3}], conflicts: [], merged: []});
    if (c.baseVersion === 3) serverPriority = (c.data as {priority: string}).priority;
    return reply({applied: [{table: "tasks", key: t.id, version: 4}], conflicts: [], merged: []});
  }));
  setServerAvailable(true);
  await flush();
  await updateTask(t.id, {title: "second edit"});
  await flush();
  expect(serverPriority).toBe("high");
});
