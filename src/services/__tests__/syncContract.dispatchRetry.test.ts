/**
 * Dispatch/retry contract (review round 2, findings R01–R05), adopted
 * verbatim as permanent regressions. On the reviewed
 * implementation all five failed; the fixes must keep them green:
 *  - settings retain the acknowledged _v across replacement writes (R05)
 *  - a retry resends the frozen request; later edits ship separately (R01)
 *  - compaction preserves dependency order (R02)
 *  - remote tombstones apply even while a local put is pending (R04)
 *  - pending edits rebase onto merged rows, keeping remote fields (R03)
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../sync";
import { db } from "../../db/database";
import { createProject, updateProject } from "../projectService";
import { createTask, updateTask } from "../taskService";
import { clearPendingChanges, setActiveUser, setOnEnqueued } from "../sync/outbox";
import { flush, setServerAvailable, setOnConflicts } from "../sync/dispatch";
import { scheduleCatchUp, saveCursor, saveGeneration } from "../sync/remote";
import type { Change } from "../sync/types";
import { updateSettings } from "../settingsService";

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

it("review: replacing settings must retain the acknowledged server version", async () => {
  let calls = 0;
  let secondBase: number | undefined;
  vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
    const c = JSON.parse(options.body).changes[0] as Change;
    if (++calls === 2) secondBase = c.baseVersion;
    return reply({ applied: [{ table: "settings", key: "app", version: calls }], conflicts: [], merged: [] });
  }));
  await updateSettings({ celebrationsEnabled: false });
  setServerAvailable(true);
  await flush();
  await updateSettings({ celebrationsEnabled: true });
  await flush();
  console.log("SETTINGS_BASE", secondBase);
  expect(secondBase).toBe(1);
});

it("review: a lost response followed by another edit must deliver the latest edit", async () => {
  const p = await createProject("first");
  const seen = new Set<string>();
  let serverName = "";
  let first = true;
  const requests: Change[][] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
    const { changes } = JSON.parse(options.body) as { changes: Change[] };
    requests.push(changes);
    for (const c of changes) {
      if (!seen.has(c.opId!)) {
        seen.add(c.opId!);
        serverName = (c.data as { name: string }).name;
      }
    }
    if (first) { first = false; throw new Error("response lost after server commit"); }
    return reply({ applied: [{ table: "projects", key: p.id, version: 1 }], conflicts: [], merged: [] });
  }));
  setServerAvailable(true);
  await flush();
  await updateProject(p.id, { name: "second" });
  await flush();
  console.log("RETRY", JSON.stringify({ names: requests.map(r => (r[0].data as {name:string}).name), opIds: requests.map(r => r[0].opId), serverName, pending: await db._outbox.count() }));
  expect(serverName).toBe("second");
});

it("review: compacted queue must keep a new parent before its children", async () => {
  const p = await createProject("parent");
  await createTask(p.id, "child");
  await updateProject(p.id, { name: "renamed parent" });
  let sent: Change[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
    sent = JSON.parse(options.body).changes;
    return reply({ applied: [], conflicts: [], merged: [] });
  }));
  setServerAvailable(true);
  await flush();
  console.log("ORDER", sent.map(c => c.table));
  expect(sent.findIndex(c => c.table === "projects")).toBeLessThan(sent.findIndex(c => c.table === "tasks"));
});

it("review: a skipped remote tombstone must be applied after the pending put conflicts", async () => {
  const p = await createProject("parent");
  const t = await createTask(p.id, "task");
  await clearPendingChanges();
  await updateTask(t.id, { title: "offline edit" });
  saveCursor("review-user", 10);
  saveGeneration("review-user", 1);
  const requested: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url) => {
    requested.push(String(url));
    if (String(url).includes("/push")) return reply({ applied: [], conflicts: [{ table: "tasks", key: t.id }], merged: [] });
    if (String(url).includes("since=10")) return reply({ cursor: 20, generation: 1, changes: [{ table: "tasks", op: "delete", key: t.id }] });
    return reply({ cursor: 20, generation: 1, changes: [] });
  }));
  await scheduleCatchUp();
  setServerAvailable(true);
  await flush();
  await scheduleCatchUp();
  console.log("TOMBSTONE", JSON.stringify({ requested, remains: !!(await db.tasks.get(t.id)), pending: await db._outbox.count() }));
  expect(await db.tasks.get(t.id)).toBeUndefined();
});

it("review: rebasing a later local put must preserve remotely merged fields", async () => {
  const p = await createProject("parent");
  const t = await createTask(p.id, "initial");
  await clearPendingChanges();
  await updateTask(t.id, { title: "first local edit" });
  let calls = 0;
  let serverPriority = "high";
  vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
    const { changes } = JSON.parse(options.body) as { changes: Change[] };
    const c = changes.find(c => c.table === "tasks")!;
    if (++calls === 1) {
      await updateTask(t.id, { title: "second local edit" });
      return reply({ applied: [], conflicts: [], merged: [{ table: "tasks", key: t.id, version: 3, data: { ...(c.data as object), priority: "high", _v: 3 } }] });
    }
    // Match the real server's fast path: matching baseVersion replaces the row.
    if (c.baseVersion === 3) serverPriority = (c.data as { priority: string }).priority;
    console.log("REBASE", JSON.stringify({ baseVersion: c.baseVersion, sentPriority: (c.data as {priority:string}).priority, serverPriority }));
    return reply({ applied: [{ table: "tasks", key: t.id, version: 4 }], conflicts: [], merged: [] });
  }));
  setServerAvailable(true);
  await flush();
  expect(serverPriority).toBe("high");
});
