/**
 * Round-3 review probes (UPDATE-TECHNICAL-REVIEW-ROUND-3 T01/T02), adopted
 * as permanent regressions. On the reviewed implementation both failed:
 *  - T01: catch-up must quarantine old-generation queued work at a restore
 *    transition, never relabel and send it under the new generation.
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

it("round3: old-generation pending writes must not be relabelled after snapshot", async () => {
  saveCursor("review-user", 10);
  saveGeneration("review-user", 1);
  await createProject("stale pre-restore project");
  const pushes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url, options) => {
    if (String(url).includes("/push")) {
      pushes.push(JSON.parse(options.body));
      return reply({ applied: [], conflicts: [], merged: [] });
    }
    if (String(url).includes("/changes")) return reply({generation: 2, cursor: 20, changes: []});
    return reply({generation: 2, cursor: 20, tables: {}});
  }));
  await scheduleCatchUp();
  setServerAvailable(true);
  await flush();
  console.log("STALE_GENERATION_PUSH", JSON.stringify(pushes));
  expect(pushes).toHaveLength(0);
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
