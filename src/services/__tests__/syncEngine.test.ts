import { beforeEach, describe, expect, it } from "vitest";
// Installs the sync middleware on db for this test file.
import "../sync";
import { db } from "../../db/database";
import { clearDatabase, seedProject } from "../../test/helpers";
import { applyRemoteChanges, replaceLocalFromSnapshot } from "../sync/remote";
import { clearPendingChanges, setActiveUser } from "../sync/outbox";
import { createTask, updateTask } from "../taskService";

describe("sync engine core guarantees", () => {
  beforeEach(async () => {
    localStorage.removeItem("focus:no-sync");
    await clearDatabase();
    await clearPendingChanges();
    setActiveUser("");
  });

  it("F03: the queue row commits atomically with the domain write", async () => {
    const project = await seedProject();
    const task = await createTask(project.id, "Atomic", "backlog");
    // Both the row and its outbox entry exist; neither can exist alone
    // because they share one IndexedDB transaction.
    const rows = await db._outbox.orderBy("seq").toArray();
    expect(rows.some((r) => r.change.table === "tasks" && r.change.key === task.id)).toBe(true);
    expect(await db.tasks.get(task.id)).toBeDefined();
  });

  it("F03: a failed domain write leaves no queue row behind", async () => {
    const project = await seedProject();
    const task = await createTask(project.id, "Once", "backlog");
    await clearPendingChanges();
    // Primary-key conflict: bulkAdd of an existing id fails the transaction.
    await expect(
      db.transaction("rw", [db.tasks], async () => {
        await db.tasks.add({ ...task });
      }),
    ).rejects.toThrow();
    expect(await db._outbox.count()).toBe(0);
  });

  it("C02: every change in one transaction shares a group id", async () => {
    const project = await seedProject();
    await clearPendingChanges();
    const task = await createTask(project.id, "Grouped", "focus"); // task + session + activity
    const rows = await db._outbox.orderBy("seq").toArray();
    const groupsOf = (table: string) =>
      rows.filter((r) => r.change.table === table).map((r) => r.groupId);
    expect(rows.length).toBeGreaterThan(1);
    // The focus transition writes task + session together — same group.
    const taskGroups = groupsOf("tasks").filter((g) =>
      groupsOf("focusSessions").includes(g),
    );
    expect(taskGroups.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.change.opId)).toBe(true);
    expect(rows.some((r) => r.change.key === task.id)).toBe(true);
  });

  it("F04: remote data never clobbers a row with queued local intent", async () => {
    setActiveUser("u1");
    const project = await seedProject();
    const task = await createTask(project.id, "Mine", "backlog");
    await updateTask(task.id, { title: "Mine, edited" });
    // Server echoes an older version of the row while the edit is queued.
    await applyRemoteChanges([
      {
        table: "tasks",
        op: "put",
        key: task.id,
        data: { ...(await db.tasks.get(task.id)), title: "Stale from server" },
      },
    ]);
    expect((await db.tasks.get(task.id))?.title).toBe("Mine, edited");
    // A row without pending intent applies normally.
    await clearPendingChanges();
    await applyRemoteChanges([
      {
        table: "tasks",
        op: "put",
        key: task.id,
        data: { ...(await db.tasks.get(task.id)), title: "Fresh from server" },
      },
    ]);
    expect((await db.tasks.get(task.id))?.title).toBe("Fresh from server");
  });

  it("C03: a snapshot replace overlays still-queued local work", async () => {
    setActiveUser("u1");
    const project = await seedProject();
    const task = await createTask(project.id, "Unpushed", "backlog");
    // Server snapshot knows nothing about the local task yet.
    await replaceLocalFromSnapshot({ tables: { projects: [project] }, cursor: 7 });
    expect(await db.tasks.get(task.id)).toBeDefined();
    expect(await db.projects.get(project.id)).toBeDefined();
  });

  it("C01/AB01: a malformed server row rejects the whole batch and demands recovery", async () => {
    // Since round 11 a delta body is atomic: one malformed row means
    // NOTHING applies and no boundary publishes — the returned flag forces
    // the snapshot fallback, which delivers the valid rows instead
    // (recovery covered by syncContract.invalidRowRecovery.test.ts).
    const needsRecovery = await applyRemoteChanges([
      { table: "tasks", op: "put", key: "bad", data: { id: "bad", nonsense: true } },
      {
        table: "tags",
        op: "put",
        key: "t1",
        data: { id: "t1", name: "ok", createdAt: "2026-01-01T00:00:00.000Z" },
      },
    ]);
    expect(needsRecovery).toBe(true);
    expect(await db.tasks.get("bad")).toBeUndefined();
    expect(await db.tags.get("t1")).toBeUndefined();
    // A fully valid body still applies normally.
    expect(
      await applyRemoteChanges([
        {
          table: "tags",
          op: "put",
          key: "t1",
          data: { id: "t1", name: "ok", createdAt: "2026-01-01T00:00:00.000Z" },
        },
      ]),
    ).toBe(false);
    expect((await db.tags.get("t1"))?.name).toBe("ok");
  });
});
