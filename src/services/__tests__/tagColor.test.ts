import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase } from "../../test/helpers";
import { createTag, updateTag } from "../tagService";

describe("tag colors", () => {
  beforeEach(clearDatabase);

  it("keeps the color chosen at creation", async () => {
    const tag = await createTag("design", "#34d399");
    expect((await db.tags.get(tag.id))!.color).toBe("#34d399");
  });

  it("recolors a tag in place: name and identity are untouched", async () => {
    const tag = await createTag("design", "#34d399");
    await updateTag(tag.id, { color: "#f87171" });
    const after = (await db.tags.get(tag.id))!;
    expect(after.color).toBe("#f87171");
    expect(after.name).toBe("design");
    expect(after.id).toBe(tag.id);
  });
});
