import { beforeEach, describe, expect, it } from "vitest";
// Importing the sync module installs the outbox/LWW middleware on db.
import "../sync";
import { db } from "../../db/database";
import { clearDatabase, seedProject } from "../../test/helpers";
import { createTask, updateTask } from "../taskService";

type Stamped = { _f?: Record<string, number> };

describe("per-field LWW clocks on tasks", () => {
  beforeEach(async () => {
    localStorage.removeItem("focus:no-sync");
    localStorage.removeItem("focus:outbox");
    await clearDatabase();
  });

  it("stamps a clock for every field on create", async () => {
    const project = await seedProject();
    const task = await createTask(project.id, "Clocked", "ready");
    const row = (await db.tasks.get(task.id)) as Stamped;
    expect(row._f).toBeDefined();
    expect(row._f!.title).toBeGreaterThan(0);
    expect(row._f!.priority).toBeGreaterThan(0);
    expect(row._f!.status).toBeGreaterThan(0);
  });

  it("bumps only the changed fields' clocks on update", async () => {
    const project = await seedProject();
    const task = await createTask(project.id, "Clocked", "ready");
    const before = (await db.tasks.get(task.id)) as Stamped;

    await updateTask(task.id, { priority: "high" });
    const after = (await db.tasks.get(task.id)) as Stamped;

    expect(after._f!.priority).toBeGreaterThan(before._f!.priority);
    expect(after._f!.title).toBe(before._f!.title);
    expect(after._f!.status).toBe(before._f!.status);
    // updatedAt changes on every update, so its clock moves too.
    expect(after._f!.updatedAt).toBeGreaterThan(before._f!.updatedAt);
  });

  it("clocks are strictly monotonic even for rapid edits", async () => {
    const project = await seedProject();
    const task = await createTask(project.id, "Clocked", "ready");
    const seen: number[] = [];
    for (const priority of ["low", "medium", "high"] as const) {
      await updateTask(task.id, { priority });
      const row = (await db.tasks.get(task.id)) as Stamped;
      seen.push(row._f!.priority);
    }
    expect(seen[1]).toBeGreaterThan(seen[0]);
    expect(seen[2]).toBeGreaterThan(seen[1]);
  });
});
