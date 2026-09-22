/**
 * Round-5 review probes (UPDATE-TECHNICAL-REVIEW-ROUND-5 V01/V02), adopted
 * as permanent regressions. On the reviewed implementation both failed:
 *  - V01: a remote update skipped over pending local intent is retained as
 *    an authoritative shadow; a later historical acknowledgement reconciles
 *    against it instead of finalizing the replica behind server state the
 *    cursor already passed.
 *  - V02: snapshot application is monotonic in generation and ordered by
 *    cursor within one — a delayed pre-restore response can neither roll
 *    back `_meta` nor quarantine valid new-generation work.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../sync";
import { db } from "../../db/database";
import { createProject } from "../projectService";
import { createTask, updateTask } from "../taskService";
import { clearPendingChanges, setActiveUser, setOnEnqueued, setActiveGeneration, getGeneration } from "../sync/outbox";
import { flush, setServerAvailable, setOnConflicts } from "../sync/dispatch";
import { scheduleCatchUp, saveCursor, saveGeneration, applyRemoteChanges, replaceLocalFromSnapshot } from "../sync/remote";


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

it("round5: replay must not replace a newer remote update skipped while pending", async () => {
  setActiveGeneration(1);
  saveGeneration("review-user", 1);
  const p = await createProject("parent");
  const t = await createTask(p.id, "task");
  await clearPendingChanges();
  await updateTask(t.id, {title: "edited"});
  const mergedRow = {...(await db.tasks.get(t.id)), priority: "high", _v: 3};
  let pushes = 0;
  vi.stubGlobal("fetch", vi.fn(async (url) => {
    if (!String(url).includes("/push")) return reply({generation:1, cursor:20, changes:[]});
    if (++pushes === 1) throw new Error("merge committed; response lost");
    return reply({applied:[], conflicts:[], merged:[{table:"tasks", key:t.id, version:3, data:mergedRow}]});
  }));
  setServerAvailable(true);
  await flush();
  await applyRemoteChanges([{table:"tasks", op:"put", key:t.id, data:{...mergedRow, priority:"low", _v:4}}]);
  saveCursor("review-user", 20);
  await flush();
  await scheduleCatchUp();
  expect((await db.tasks.get(t.id))?.priority).toBe("low");
});

it("round5: delayed snapshot must not roll back an adopted restore generation", async () => {
  // Two tabs can fetch snapshots concurrently; a generation-1 response arrives last.
  await replaceLocalFromSnapshot({cursor:20, generation:2, tables:{}} as Parameters<typeof replaceLocalFromSnapshot>[0]);
  await createProject("new generation work");
  await replaceLocalFromSnapshot({cursor:10, generation:1, tables:{}} as Parameters<typeof replaceLocalFromSnapshot>[0]);
  console.log("DELAYED_SNAPSHOT", {generation:await getGeneration("review-user"), queue:await db._outbox.toArray()});
  expect(await getGeneration("review-user")).toBe(2);
  expect((await db._outbox.toArray())[0].quarantined).toBeUndefined();
});
