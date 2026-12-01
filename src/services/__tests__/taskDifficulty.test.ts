import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase, seedProject } from "../../test/helpers";
import { createTask, moveTask, updateTask } from "../taskService";

describe("task difficulty", () => {
  beforeEach(clearDatabase);

  it("is set at creation and changeable later", async () => {
    const project = await seedProject();
    const task = await createTask(project.id, "Slay the refactor", "backlog", {
      difficulty: "boss",
    });
    expect((await db.tasks.get(task.id))!.difficulty).toBe("boss");

    await updateTask(task.id, { difficulty: "medium" });
    expect((await db.tasks.get(task.id))!.difficulty).toBe("medium");
    const activities = await db.taskActivities.where("taskId").equals(task.id).toArray();
    expect(activities.some((a) => a.type === "difficulty_changed")).toBe(true);
  });

  it("clears with null and survives completion (the defeat is display-only)", async () => {
    const project = await seedProject();
    const task = await createTask(project.id, "Tame the raptor", "backlog", {
      difficulty: "medium",
    });

    const { task: done, completed } = await moveTask(task.id, "done");
    expect(completed).toBe(true);
    // The dino stays on the task - the card shows it defeated, nothing is erased.
    expect(done.difficulty).toBe("medium");

    await updateTask(task.id, { difficulty: null });
    expect((await db.tasks.get(task.id))!.difficulty).toBeUndefined();
  });
});
