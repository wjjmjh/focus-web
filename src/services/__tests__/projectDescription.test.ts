import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase } from "../../test/helpers";
import { createProject, updateProject } from "../projectService";
import { mergeCrdt, textOf } from "../textCrdt";

describe("project description clearing", () => {
  beforeEach(clearDatabase);

  it("tombstones the CRDT when the description is cleared", async () => {
    const p = await createProject("P", { description: "old words" });
    await updateProject(p.id, { description: undefined });
    const after = await db.projects.get(p.id);
    expect(after?.description).toBeUndefined();
    // The CRDT must agree with the cleared field: all elements tombstoned.
    expect(textOf(after?.descriptionCrdt ?? [])).toBe("");
  });

  it("a merge after clearing cannot resurrect the old text", async () => {
    const p = await createProject("P", { description: "old words" });
    const before = (await db.projects.get(p.id))!.descriptionCrdt!;
    await updateProject(p.id, { description: undefined });
    const after = (await db.projects.get(p.id))!.descriptionCrdt!;
    // Simulate the server merging the cleared state with a stale replica.
    expect(textOf(mergeCrdt(before, after))).toBe("");
  });
});
