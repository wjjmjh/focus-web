/**
 * Round-4 review probes (UPDATE-TECHNICAL-REVIEW-ROUND-4 U01/U02), adopted
 * as permanent regressions. On the reviewed implementation both failed:
 *  - U01: a tab must stamp new mutations with the SHARED workspace
 *    generation (transactional `_meta`), so work created after another tab
 *    adopted a restore syncs under the new generation instead of sticking
 *    unsendably to a stale per-tab value.
 *  - U02: an operation receipt proves what the operation did, not that its
 *    row is still current - a replayed historical merge must not resurrect
 *    a deletion (or regress a version) that catch-up already consumed.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../sync";
import { db } from "../../db/database";
import { createProject } from "../projectService";
import { createTask, updateTask } from "../taskService";
import { clearPendingChanges, setActiveUser, setOnEnqueued, setActiveGeneration } from "../sync/outbox";
import { flush, setServerAvailable, setOnConflicts } from "../sync/dispatch";
import { scheduleCatchUp, saveCursor, saveGeneration, applyRemoteChanges } from "../sync/remote";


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

it("round4: a second tab must adopt a generation already saved by another tab", async () => {
  saveCursor("review-user", 10);
  saveGeneration("review-user", 1);
  // Another window updates shared localStorage; this window retains module state.
  localStorage.setItem("focus:generation:review-user", "2");
  const pushes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url, options) => {
    if (String(url).includes("/push")) {
      pushes.push(JSON.parse(options.body));
      return reply({applied: [], conflicts: [], merged: []});
    }
    return reply({generation: 2, cursor: 20, changes: []});
  }));
  await scheduleCatchUp();
  await createProject("new work after restore");
  setServerAvailable(true);
  await flush();
  const rows = await db._outbox.toArray();
  console.log("OTHER_TAB_QUEUE", rows.map(r => ({generation:r.generation, quarantined:r.quarantined})));
  expect(pushes).toHaveLength(1);
});

it("round4: replayed merge must not resurrect a deletion already consumed by catch-up", async () => {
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
  await applyRemoteChanges([{table:"tasks", op:"delete", key:t.id}]);
  saveCursor("review-user", 20);
  expect(await db.tasks.get(t.id)).toBeUndefined();
  await flush();
  await scheduleCatchUp();
  expect(await db.tasks.get(t.id)).toBeUndefined();
});
