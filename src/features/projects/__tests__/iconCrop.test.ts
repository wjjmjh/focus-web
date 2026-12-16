import { describe, expect, it } from "vitest";
import {
  applyPan,
  applyZoom,
  coverScale,
  cropSourceRect,
  initialCrop,
  MAX_ZOOM,
} from "../projectIcon";

const FRAME = 240;

/** The cover invariant: the image always spans the whole frame. */
function expectCovers(state: { z: number; x: number; y: number }, w: number, h: number) {
  const s = coverScale(w, h, FRAME) * state.z;
  expect(state.x).toBeLessThanOrEqual(0);
  expect(state.y).toBeLessThanOrEqual(0);
  expect(state.x + w * s).toBeGreaterThanOrEqual(FRAME - 1e-6);
  expect(state.y + h * s).toBeGreaterThanOrEqual(FRAME - 1e-6);
}

describe("icon crop math", () => {
  it("starts centered at cover scale", () => {
    const c = initialCrop(1000, 500, FRAME);
    // Short side (height) exactly fills the frame; width overflows evenly.
    expect(c.y).toBeCloseTo(0);
    expect(c.x).toBeCloseTo((FRAME - 1000 * (FRAME / 500)) / 2);
    expectCovers(c, 1000, 500);
  });

  it("clamps panning so the frame never shows past the image", () => {
    const c = initialCrop(1000, 500, FRAME);
    const left = applyPan(c, 10_000, 10_000, 1000, 500, FRAME);
    expect(left.x).toBe(0);
    expect(left.y).toBe(0);
    const right = applyPan(c, -10_000, -10_000, 1000, 500, FRAME);
    expectCovers(right, 1000, 500);
  });

  it("zooming about a point keeps that image point stationary", () => {
    let c = applyPan(initialCrop(1000, 800, FRAME), -37, -21, 1000, 800, FRAME);
    const [px, py] = [60, 180];
    const s1 = coverScale(1000, 800, FRAME) * c.z;
    const imagePoint = { x: (px - c.x) / s1, y: (py - c.y) / s1 };
    c = applyZoom(c, 2.5, 1000, 800, FRAME, px, py);
    const s2 = coverScale(1000, 800, FRAME) * c.z;
    expect(c.x + imagePoint.x * s2).toBeCloseTo(px, 6);
    expect(c.y + imagePoint.y * s2).toBeCloseTo(py, 6);
    expectCovers(c, 1000, 800);
  });

  it("clamps zoom to [1, MAX_ZOOM] and re-establishes cover when zooming out", () => {
    let c = initialCrop(600, 600, FRAME);
    c = applyZoom(c, 100, 600, 600, FRAME);
    expect(c.z).toBe(MAX_ZOOM);
    c = applyPan(c, -10_000, -10_000, 600, 600, FRAME);
    c = applyZoom(c, 0.01, 600, 600, FRAME);
    expect(c.z).toBe(1);
    expectCovers(c, 600, 600);
  });

  it("maps the frame back to a source rect inside the image", () => {
    let c = initialCrop(3000, 2000, FRAME);
    c = applyZoom(c, 3, 3000, 2000, FRAME, 40, 200);
    c = applyPan(c, -55, 13, 3000, 2000, FRAME);
    const { sx, sy, side } = cropSourceRect(c, 3000, 2000, FRAME);
    expect(sx).toBeGreaterThanOrEqual(0);
    expect(sy).toBeGreaterThanOrEqual(0);
    expect(sx + side).toBeLessThanOrEqual(3000 + 1e-6);
    expect(sy + side).toBeLessThanOrEqual(2000 + 1e-6);
    // Zoom 3 on a 2000px short side: the crop square is 2000/3 px.
    expect(side).toBeCloseTo(2000 / 3, 6);
  });
});
