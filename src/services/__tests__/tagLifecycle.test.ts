import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase, seedProject, seedTask } from "../../test/helpers";
import { createTag, deleteTag } from "../tagService";
import { setTaskTags } from "../taskService";
import { updateProject } from "../projectService";

describe("tag deletion maintains merge metadata (C06)", () => {
  beforeEach(clearDatabase);

  it("stamps a removal clock on tasks and strips project references", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Tagged");
    const tag = await createTag("urgent");
    await setTaskTags(task.id, [tag.id]);
    await updateProject(project.id, { tagIds: [tag.id] });

    await deleteTag(tag.id);

    const t = (await db.tasks.get(task.id))!;
    expect(t.tagIds).toEqual([]);
    // The remove is recorded in the OR-set clocks, so a merge with a stale
    // replica sees "removed after added" instead of resurrecting it.
    expect(t.tagClocks?.[tag.id]?.r).toBeGreaterThanOrEqual(t.tagClocks?.[tag.id]?.a ?? 0);
    const p = (await db.projects.get(project.id))!;
    expect(p.tagIds ?? []).toEqual([]);
    expect(p.tagClocks?.[tag.id]?.r).toBeDefined();
  });

  it("concurrent duplicate creates collapse to one tag", async () => {
    const [a, b] = await Promise.all([createTag("Deep Work"), createTag("deep work")]);
    expect(a.id).toBe(b.id);
    expect(await db.tags.count()).toBe(1);
  });
});
