import { beforeEach, describe, expect, it } from "vitest";
// Installs the sync middleware on db for this test file.
import "../sync";
import { clearDatabase, seedProject } from "../../test/helpers";
import { createTask, deleteTask } from "../taskService";
import { deleteProject } from "../projectService";

interface Change {
  table: string;
  op: string;
  key?: string;
}

function outbox(): Change[] {
  return JSON.parse(localStorage.getItem("focus:outbox") ?? "[]") as Change[];
}

describe("sync outbox safety", () => {
  beforeEach(async () => {
    localStorage.removeItem("focus:no-sync");
    await clearDatabase();
    localStorage.removeItem("focus:outbox");
  });

  it("deleting a task records per-key deletes — never a table clear", async () => {
    const project = await seedProject();
    const task = await createTask(project.id, "Doomed", "focus"); // has a session
    localStorage.removeItem("focus:outbox");

    await deleteTask(task.id);

    const ops = outbox();
    expect(ops.length).toBeGreaterThan(0);
    // The catastrophic op: a range delete recorded as a whole-table clear
    // would wipe rows this client never touched, server-side.
    expect(ops.filter((c) => c.op === "clear")).toEqual([]);
    expect(ops.every((c) => c.op !== "delete" || typeof c.key === "string")).toBe(true);
    expect(ops.some((c) => c.table === "tasks" && c.op === "delete" && c.key === task.id)).toBe(
      true,
    );
  });

  it("deleting a whole project still never emits a table clear", async () => {
    const project = await seedProject();
    const a = await createTask(project.id, "A", "ready");
    await createTask(project.id, "B", "focus");
    localStorage.removeItem("focus:outbox");

    await deleteProject(project.id);

    const ops = outbox();
    expect(ops.filter((c) => c.op === "clear")).toEqual([]);
    expect(ops.some((c) => c.table === "tasks" && c.key === a.id && c.op === "delete")).toBe(true);
    expect(ops.some((c) => c.table === "projects" && c.key === project.id)).toBe(true);
  });
});
