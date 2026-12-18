import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase } from "../../test/helpers";
import { compareProjects, createProject, reorderProjects } from "../projectService";

async function orderedNames(): Promise<string[]> {
  const rows = await db.projects.toArray();
  return rows.sort(compareProjects).map((p) => p.name);
}

describe("project reordering", () => {
  beforeEach(clearDatabase);

  it("orders by name until the first drag", async () => {
    await createProject("Charlie");
    await createProject("Alpha");
    await createProject("Bravo");
    expect(await orderedNames()).toEqual(["Alpha", "Bravo", "Charlie"]);
  });

  it("the first drag materializes the whole order", async () => {
    const c = await createProject("Charlie");
    const a = await createProject("Alpha");
    const b = await createProject("Bravo");
    // Drag Charlie to the front of the alphabetical list.
    await reorderProjects([c.id, a.id, b.id], c.id);
    expect(await orderedNames()).toEqual(["Charlie", "Alpha", "Bravo"]);
    for (const row of await db.projects.toArray()) {
      expect(typeof row.sortOrder).toBe("string");
      expect(row.sortOrder).not.toBe("");
    }
  });

  it("later drags touch only the moved project", async () => {
    const a = await createProject("Alpha");
    const b = await createProject("Bravo");
    const c = await createProject("Charlie");
    await reorderProjects([c.id, a.id, b.id], c.id);
    const before = new Map(
      (await db.projects.toArray()).map((p) => [p.id, p.sortOrder]),
    );
    // Move Bravo between Charlie and Alpha.
    await reorderProjects([c.id, b.id, a.id], b.id);
    expect(await orderedNames()).toEqual(["Charlie", "Bravo", "Alpha"]);
    const after = new Map((await db.projects.toArray()).map((p) => [p.id, p.sortOrder]));
    expect(after.get(a.id)).toBe(before.get(a.id));
    expect(after.get(c.id)).toBe(before.get(c.id));
    expect(after.get(b.id)).not.toBe(before.get(b.id));
  });

  it("projects created after a drag join at the end, by name", async () => {
    const b = await createProject("Bravo");
    const a = await createProject("Alpha");
    await reorderProjects([b.id, a.id], b.id);
    await createProject("Aardvark");
    await createProject("Zebra");
    expect(await orderedNames()).toEqual(["Bravo", "Alpha", "Aardvark", "Zebra"]);
  });
});
