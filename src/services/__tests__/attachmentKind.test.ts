import { describe, expect, it } from "vitest";
import { isMediaAttachment, isMediaType } from "../attachmentService";

describe("attachment section classification", () => {
  it("classifies by MIME type when no explicit kind is stored", () => {
    expect(isMediaAttachment({ mimeType: "image/png" })).toBe(true);
    expect(isMediaAttachment({ mimeType: "video/mp4" })).toBe(true);
    expect(isMediaAttachment({ mimeType: "application/pdf" })).toBe(false);
    expect(isMediaType(undefined)).toBe(false);
  });

  it("lets the section the user added it to override the MIME type", () => {
    // An image dropped onto Attachments stays a file…
    expect(isMediaAttachment({ mimeType: "image/png", kind: "file" })).toBe(false);
    // …and an explicit media kind is media regardless.
    expect(isMediaAttachment({ mimeType: "image/png", kind: "media" })).toBe(true);
  });
});
