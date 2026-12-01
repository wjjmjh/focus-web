import Dexie from "dexie";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// Installs the sync middleware on db for this test file.
import "../sync";
import { db } from "../../db/database";
import { createProject } from "../projectService";
import { getSharedCursor, cursorMetaKey, clearPendingChanges, setActiveGeneration, setActiveUser, setOnEnqueued } from "../sync/outbox";
import { setOnConflicts, setServerAvailable } from "../sync/dispatch";
import { applyRemoteChanges, saveCursor, saveGeneration, forceSnapshot, replaceLocalFromSnapshot } from "../sync/remote";

/**
 * Cursor-publication contract (review round 10, finding AA01), adopted
 * verbatim as a permanent regression: progress is published ONLY inside
 * the transaction that applies the state it describes. Completion code
 * running after that transaction may mirror the committed boundary but
 * must never re-publish its own response cursor - a delta queued behind
 * the snapshot transaction may already have advanced the shared boundary.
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

it("round10: snapshot mirror must not overwrite a newer committed delta cursor", async () => {
  const p=await createProject("initial");
  await clearPendingChanges();
  saveCursor("review-user",10);
  await db._meta.get(cursorMetaKey("review-user"));
  let queued: Promise<boolean> | undefined;
  const hook = (mods: object, key: string) => {
    if (key === cursorMetaKey("review-user") && (mods as { value?: unknown }).value === 20 && !queued) {
      // Simulate another tab queuing its own transaction while snapshot holds the stores.
      queued = Dexie.ignoreTransaction(() => applyRemoteChanges(
        [{table:"projects",op:"put",key:p.id,data:{...p,name:"newer",_v:3}}],
        {generation:1,toCursor:30},
      ));
    }
  };
  db._meta.hook("updating",hook);
  vi.stubGlobal("fetch",vi.fn(async()=>reply({generation:1,cursor:20,tables:{projects:[{...p,name:"snapshot",_v:2}]}})));
  try {
    await forceSnapshot();
    await queued;
    const cursor=await getSharedCursor("review-user");
    expect(cursor).toBe(30);
    expect((await db.projects.get(p.id))?.name).toBe("newer");
  } finally { db._meta.hook("updating").unsubscribe(hook); }
});

it("round10: an intermediate stale snapshot after the race is rejected against the newer boundary", async () => {
  // Same interleaving as above (snapshot cursor 20, queued delta cursor 30),
  // then a snapshot from BETWEEN the two boundaries arrives. With the shared
  // cursor held at 30 it must publish nothing (reviewer acceptance, AA01).
  const p=await createProject("initial");
  await clearPendingChanges();
  saveCursor("review-user",10);
  await db._meta.get(cursorMetaKey("review-user"));
  let queued: Promise<boolean> | undefined;
  const hook = (mods: object, key: string) => {
    if (key === cursorMetaKey("review-user") && (mods as { value?: unknown }).value === 20 && !queued) {
      queued = Dexie.ignoreTransaction(() => applyRemoteChanges(
        [{table:"projects",op:"put",key:p.id,data:{...p,name:"newer",_v:3}}],
        {generation:1,toCursor:30},
      ));
    }
  };
  db._meta.hook("updating",hook);
  vi.stubGlobal("fetch",vi.fn(async()=>reply({generation:1,cursor:20,tables:{projects:[{...p,name:"snapshot",_v:2}]}})));
  try {
    await forceSnapshot();
    await queued;
  } finally { db._meta.hook("updating").unsubscribe(hook); }
  const stale = await replaceLocalFromSnapshot({
    cursor: 25,
    generation: 1,
    tables: { projects: [{ ...p, name: "intermediate", _v: 2 }] },
  } as Parameters<typeof replaceLocalFromSnapshot>[0]);
  expect(stale.applied).toBe(false);
  expect(await getSharedCursor("review-user")).toBe(30);
  expect((await db.projects.get(p.id))?.name).toBe("newer");
});
