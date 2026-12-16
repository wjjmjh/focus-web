import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProjectIcon } from "../ProjectIcon";
import { iconText, isIconImage } from "../projectIcon";

const DATA_URL = "data:image/webp;base64,AAAA";

describe("project icons", () => {
  it("tells emoji and image icons apart", () => {
    expect(isIconImage(undefined)).toBe(false);
    expect(isIconImage("🚀")).toBe(false);
    expect(isIconImage(DATA_URL)).toBe(true);
  });

  it("contributes emoji but never data URLs to plain-text contexts", () => {
    expect(iconText(undefined)).toBe("");
    expect(iconText("🚀")).toBe("🚀 ");
    expect(iconText(DATA_URL)).toBe("");
  });

  it("renders an emoji icon as text", () => {
    const { container } = render(<ProjectIcon icon="🚀" />);
    expect(container.textContent).toContain("🚀");
    expect(container.querySelector("img")).toBeNull();
  });

  it("renders an image icon as a decorative img", () => {
    const { container } = render(<ProjectIcon icon={DATA_URL} />);
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe(DATA_URL);
    expect(img?.getAttribute("alt")).toBe("");
    // The 5KB-ish data URL must never leak into visible text.
    expect(container.textContent?.trim()).toBe("");
  });

  it("renders nothing without an icon", () => {
    const { container } = render(<ProjectIcon icon={undefined} />);
    expect(container.innerHTML).toBe("");
  });
});
