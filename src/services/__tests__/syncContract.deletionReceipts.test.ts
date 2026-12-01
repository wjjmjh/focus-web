/**
 * Round-7 review probes (UPDATE-TECHNICAL-REVIEW-ROUND-7 X01/X02), adopted
 * as permanent regressions. On the reviewed implementation both failed:
 *  - X01: a creation that has been SENT is not "certainly unsent" - when a
 *    snapshot omits its row, absence is recorded so the eventual receipt
 *    cannot re-install it (self-healing via delta if the create in fact
 *    applied fresh after the snapshot).
 *  - X02: a delete acknowledgement reconciles as a deletion; it is never
 *    version-compared against a retained live-row shadow.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// Installs the sync middleware on db for this test file.
import "../sync";
import { db } from "../../db/database";
import { createProject } from "../projectService";
import { createTask } from "../taskService";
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

it("round7: snapshot absence after an unacknowledged creation must survive its replay", async () => {
  const p = await createProject("created then remotely deleted");
  let calls=0;
  vi.stubGlobal("fetch", vi.fn(async () => {
    if (++calls===1) throw new Error("creation committed; response lost");
    return reply({applied:[{table:"projects",key:p.id,version:1}],conflicts:[],merged:[]});
  }));
  setServerAvailable(true);
  await flush();
  // Server has since deleted this creation; snapshot is after both commits.
  await replaceLocalFromSnapshot({cursor:30,generation:1,tables:{}} as Parameters<typeof replaceLocalFromSnapshot>[0]);
  saveCursor("review-user",30);
  await flush();
  expect(await db.projects.get(p.id)).toBeUndefined();
});

it("round7: a replayed delete must not install an older retained put", async () => {
  const p=await createProject("parent");
  const t=await createTask(p.id,"task");
  await clearPendingChanges();
  await db.tasks.delete(t.id);
  // A put committed before our deletion arrives while the deletion is queued.
  await applyRemoteChanges([{table:"tasks",op:"put",key:t.id,data:{...t,_v:4}}]);
  let calls=0;
  vi.stubGlobal("fetch",vi.fn(async()=>{
    if (++calls===1) throw new Error("delete committed; response lost");
    // Actual stored delete receipt has no version, so replay returns zero.
    return reply({applied:[{table:"tasks",key:t.id,version:0}],conflicts:[],merged:[]});
  }));
  setServerAvailable(true);
  await flush();
  await flush();
  expect(await db.tasks.get(t.id)).toBeUndefined();
});
