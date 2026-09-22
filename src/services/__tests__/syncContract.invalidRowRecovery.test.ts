import { afterEach, beforeEach, expect, it, vi } from "vitest";
// Installs the sync middleware on db for this test file.
import "../sync";
import { db } from "../../db/database";
import { createProject } from "../projectService";
import { getSharedCursor, clearPendingChanges, setActiveGeneration, setActiveUser, setOnEnqueued } from "../sync/outbox";
import { setOnConflicts, setServerAvailable } from "../sync/dispatch";
import { saveCursor, saveGeneration, scheduleCatchUp } from "../sync/remote";

/**
 * Invalid-row recovery contract (review round 11, finding AB01), probe
 * adopted verbatim as a permanent regression: a delta body containing a
 * row that fails validation publishes NOTHING — neither rows nor cursor
 * boundary. The cursor keeps pointing before the hole, so the snapshot
 * fallback is durably required: even if it fails and the client reloads,
 * the next catch-up re-encounters the hole instead of treating the
 * rejected boundary as processed.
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

it("round11: failed fallback must not leave progress beyond a rejected row", async () => {
  saveCursor("review-user",10);
  await getSharedCursor("review-user");
  vi.stubGlobal("fetch",vi.fn(async (url)=>{
    if (String(url).includes("/snapshot")) return new Response("unavailable",{status:503});
    return reply({generation:1,cursor:20,changes:[{table:"projects",op:"put",key:"invalid",data:{id:"invalid",name:123,_v:1}}]});
  }));
  await scheduleCatchUp();
  expect(await getSharedCursor("review-user")).toBe(10);
});

it("round11: recovery after a failed fallback still revisits the missing state", async () => {
  // Reviewer acceptance: after reload or reconnect, the rejected boundary
  // must not count as complete. Durability rests on the cursor itself —
  // the shared `_meta` value a fresh boot reads is still 10, so the next
  // catch-up re-requests from before the hole with no extra marker.
  const p = await createProject("recovered");
  await db.projects.delete(p.id);
  await clearPendingChanges();
  saveCursor("review-user",10);
  await getSharedCursor("review-user");
  vi.stubGlobal("fetch",vi.fn(async (url)=>{
    if (String(url).includes("/snapshot")) return new Response("unavailable",{status:503});
    return reply({generation:1,cursor:20,changes:[{table:"projects",op:"put",key:"invalid",data:{id:"invalid",name:123,_v:1}}]});
  }));
  await scheduleCatchUp();
  expect(await getSharedCursor("review-user")).toBe(10);
  // Reconnect: the delta is still poisoned, but the snapshot now succeeds.
  vi.stubGlobal("fetch",vi.fn(async (url)=>{
    if (String(url).includes("/snapshot")) {
      return reply({generation:1,cursor:30,tables:{projects:[{...p,name:"recovered",_v:2}]}});
    }
    return reply({generation:1,cursor:20,changes:[{table:"projects",op:"put",key:"invalid",data:{id:"invalid",name:123,_v:1}}]});
  }));
  await scheduleCatchUp();
  expect(await getSharedCursor("review-user")).toBe(30);
  expect((await db.projects.get(p.id))?.name).toBe("recovered");
  expect(await db.projects.get("invalid")).toBeUndefined();
});

it("round11: the successful fallback path converges in one pass", async () => {
  const p = await createProject("via snapshot");
  await db.projects.delete(p.id);
  await clearPendingChanges();
  saveCursor("review-user",10);
  await getSharedCursor("review-user");
  vi.stubGlobal("fetch",vi.fn(async (url)=>{
    if (String(url).includes("/snapshot")) {
      return reply({generation:1,cursor:30,tables:{projects:[{...p,name:"via snapshot",_v:2}]}});
    }
    return reply({generation:1,cursor:20,changes:[{table:"projects",op:"put",key:"invalid",data:{id:"invalid",name:123,_v:1}}]});
  }));
  await scheduleCatchUp();
  expect(await getSharedCursor("review-user")).toBe(30);
  expect((await db.projects.get(p.id))?.name).toBe("via snapshot");
});

it("round11: a mixed batch of valid and invalid rows publishes no boundary and recovers fully", async () => {
  const p = await createProject("valid row");
  await db.projects.delete(p.id);
  await clearPendingChanges();
  saveCursor("review-user",10);
  await getSharedCursor("review-user");
  vi.stubGlobal("fetch",vi.fn(async (url)=>{
    if (String(url).includes("/snapshot")) return new Response("unavailable",{status:503});
    return reply({generation:1,cursor:20,changes:[
      {table:"projects",op:"put",key:p.id,data:{...p,name:"valid row",_v:2}},
      {table:"projects",op:"put",key:"invalid",data:{id:"invalid",name:123,_v:1}},
    ]});
  }));
  await scheduleCatchUp();
  // The boundary never advanced past the hole, whatever was salvaged.
  expect(await getSharedCursor("review-user")).toBe(10);
  // Recovery delivers the valid row: nothing was lost by the rejection.
  vi.stubGlobal("fetch",vi.fn(async (url)=>{
    if (String(url).includes("/snapshot")) {
      return reply({generation:1,cursor:30,tables:{projects:[{...p,name:"valid row",_v:2}]}});
    }
    return new Response("unused",{status:500});
  }));
  await scheduleCatchUp();
  expect(await getSharedCursor("review-user")).toBe(30);
  expect((await db.projects.get(p.id))?.name).toBe("valid row");
});
