/**
 * Round-8 review probe (UPDATE-TECHNICAL-REVIEW-ROUND-8 Y01), adopted as a
 * permanent regression. On the reviewed implementation it failed: inferred
 * snapshot absence carried an unbeatable synthetic version, so the delta
 * proving the retried creation succeeded was rejected and the ack then
 * removed the row — persistent local omission of a live server row.
 * Absence of a SENT creation is now an observation (version 0 with its
 * snapshot boundary) that later authoritative evidence supersedes;
 * confirmed tombstones (acknowledged rows) remain unbeatable.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// Installs the sync middleware on db for this test file.
import "../sync";
import { db } from "../../db/database";
import { createProject } from "../projectService";
import { setActiveGeneration, setActiveUser, setOnEnqueued } from "../sync/outbox";
import { flush, setOnConflicts, setServerAvailable } from "../sync/dispatch";
import { applyRemoteChanges, saveCursor, saveGeneration, replaceLocalFromSnapshot, scheduleCatchUp } from "../sync/remote";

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

it("round8: fresh creation observed before its ack must supersede snapshot absence", async () => {
  const p=await createProject("new project");
  let calls=0;
  vi.stubGlobal("fetch", vi.fn(async (url) => {
    if (!String(url).includes("/push")) return reply({generation:1,cursor:40,changes:[]});
    if (++calls===1) throw new Error("request never reached server");
    // Retry commits the creation after the snapshot. Another tab catches it
    // up before this tab receives its acknowledgement.
    await applyRemoteChanges([{table:"projects",op:"put",key:p.id,data:{...p,_v:1}}]);
    saveCursor("review-user",40);
    return reply({applied:[{table:"projects",key:p.id,version:1}],conflicts:[],merged:[]});
  }));
  setServerAvailable(true);
  await flush();
  await replaceLocalFromSnapshot({cursor:30,generation:1,tables:{}} as Parameters<typeof replaceLocalFromSnapshot>[0]);
  saveCursor("review-user",30);
  await flush();
  await scheduleCatchUp();
  expect((await db.projects.get(p.id))?.name).toBe("new project");
});
