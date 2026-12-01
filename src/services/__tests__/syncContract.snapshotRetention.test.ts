/**
 * Round-6 review probes (UPDATE-TECHNICAL-REVIEW-ROUND-6 W01/W02), adopted
 * as permanent regressions. On the reviewed implementation both failed:
 *  - W01: a full snapshot must retain (as shadows) the authoritative rows
 *    it delivers that pending local work overlays - snapshot and delta
 *    application share one reconciliation invariant.
 *  - W02: remote rows are validated BEFORE shadow retention; a malformed
 *    row is rejected identically with or without pending local work.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// Installs the sync middleware on db for this test file.
import "../sync";
import { db } from "../../db/database";
import { createProject } from "../projectService";
import { createTask, updateTask } from "../taskService";
import { clearPendingChanges, setActiveGeneration, setActiveUser, setOnEnqueued } from "../sync/outbox";
import { flush, setOnConflicts, setServerAvailable } from "../sync/dispatch";
import { applyRemoteChanges, saveCursor, saveGeneration, replaceLocalFromSnapshot } from "../sync/remote";

/**
 * Systematic delayed-delivery orderings (round-5 feedback): the variable is
 * EVENT ORDER, not whether each operation succeeds in isolation. These
 * complement the adopted probe suites (rounds 3-5) which cover: lost merge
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

it("round6: snapshot while a receipt is pending must retain newer authoritative data", async () => {
  const p = await createProject("parent");
  const t = await createTask(p.id, "task");
  await clearPendingChanges();
  await updateTask(t.id, {title:"local edit"});
  const base = await db.tasks.get(t.id);
  let calls=0;
  vi.stubGlobal("fetch", vi.fn(async () => {
    if (++calls===1) throw new Error("merge committed; response lost");
    return reply({applied:[], conflicts:[], merged:[{table:"tasks", key:t.id, version:3, data:{...base, priority:"high", _v:3}}]});
  }));
  setServerAvailable(true);
  await flush();
  await replaceLocalFromSnapshot({cursor:40, generation:1, tables:{projects:[p], tasks:[{...base,priority:"low",_v:4}]}} as Parameters<typeof replaceLocalFromSnapshot>[0]);
  saveCursor("review-user",40);
  await flush();
  expect((await db.tasks.get(t.id))?.priority).toBe("low");
});

it("round6: malformed pending remote rows must be rejected before retention", async () => {
  const p = await createProject("parent");
  const t = await createTask(p.id, "task");
  const invalid = {...t,title:123,_v:99};
  const skipped = await applyRemoteChanges([{table:"tasks",op:"put",key:t.id,data:invalid}]);
  expect(skipped).toBe(true);
  expect(await db._shadow.count()).toBe(0);
});
