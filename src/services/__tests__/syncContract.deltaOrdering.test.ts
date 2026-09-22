/**
 * Round-9 review probe (UPDATE-TECHNICAL-REVIEW-ROUND-9 Z01), adopted as a
 * permanent regression. On the reviewed implementation it failed: a delta
 * response delayed past another tab's newer application replaced the newer
 * rows and rolled the cursor back. Delta application now commits its
 * boundary with its rows in shared `_meta`: bodies not beyond the shared
 * committed cursor apply nothing, and row puts are version-monotonic.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// Installs the sync middleware on db for this test file.
import "../sync";
import { db } from "../../db/database";
import { createProject } from "../projectService";
import { clearPendingChanges, setActiveGeneration, setActiveUser, setOnEnqueued } from "../sync/outbox";
import { setOnConflicts, setServerAvailable } from "../sync/dispatch";
import { applyRemoteChanges, saveCursor, saveGeneration, scheduleCatchUp, loadCursor } from "../sync/remote";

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

it("round9: a delayed delta must not roll back another tab's newer replica and cursor", async () => {
  const p=await createProject("initial");
  await clearPendingChanges();
  saveCursor("review-user",10);
  vi.stubGlobal("fetch",vi.fn(async()=>{
    // While tab A waits for its delta, tab B applies a newer one to shared state.
    await applyRemoteChanges([{table:"projects",op:"put",key:p.id,data:{...p,name:"newest",_v:3}}]);
    saveCursor("review-user",30);
    return reply({generation:1,cursor:20,changes:[{table:"projects",op:"put",key:p.id,data:{...p,name:"older",_v:2}}]});
  }));
  await scheduleCatchUp();
  expect((await db.projects.get(p.id))?.name).toBe("newest");
  expect(loadCursor("review-user")).toBe(30);
});
