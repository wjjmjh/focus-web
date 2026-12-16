/** A project icon is one field with two shapes: a short emoji string, or a
 * small square image inlined as a data URL. Inlining keeps icons inside the
 * ordinary record sync channel - offline-first, no fetch, no auth - which
 * is safe because images are downscaled to a few KB before they are saved. */

const ICON_IMAGE_PREFIX = "data:image/";

/** Rendered pixel size of stored icon images (display is 16-20px; 128
 * keeps them crisp on hidpi screens while staying a few KB as webp). */
const ICON_IMAGE_SIZE = 128;

/** Hard ceiling on a stored icon, in UTF-16 units. A 128px webp is ~4-8KB;
 * this bounds the pathological case (noisy alpha png) far below anything
 * that could matter to a sync record. */
export const ICON_MAX_UNITS = 64_000;

export function isIconImage(icon: string | undefined): icon is string {
  return icon !== undefined && icon.startsWith(ICON_IMAGE_PREFIX);
}

/** The icon as prefix text for plain-string contexts (search details,
 * document titles): emoji pass through, images contribute nothing. */
export function iconText(icon: string | undefined): string {
  return icon && !isIconImage(icon) ? `${icon} ` : "";
}

// ---------------------------------------------------------------- cropping
//
// The crop dialog works in frame coordinates: the square crop frame has
// side `frame`, the image is displayed at `cover-scale x zoom`, and
// (x, y) is the image's top-left relative to the frame's top-left. The
// invariant every operation preserves is cover: the image spans the whole
// frame, so x and y stay in [frame - displayed size, 0].

export interface CropState {
  /** Zoom on top of cover scale; 1 = the image exactly covers the frame. */
  z: number;
  x: number;
  y: number;
}

export const MAX_ZOOM = 5;

/** Scale at which the image's short side exactly fills the frame. */
export function coverScale(natW: number, natH: number, frame: number): number {
  return frame / Math.min(natW, natH);
}

function clamp(state: CropState, natW: number, natH: number, frame: number): CropState {
  const s = coverScale(natW, natH, frame) * state.z;
  return {
    z: state.z,
    x: Math.min(0, Math.max(frame - natW * s, state.x)),
    y: Math.min(0, Math.max(frame - natH * s, state.y)),
  };
}

/** Centered at cover scale: the starting view. */
export function initialCrop(natW: number, natH: number, frame: number): CropState {
  const s = coverScale(natW, natH, frame);
  return { z: 1, x: (frame - natW * s) / 2, y: (frame - natH * s) / 2 };
}

export function applyPan(
  state: CropState,
  dx: number,
  dy: number,
  natW: number,
  natH: number,
  frame: number,
): CropState {
  return clamp({ z: state.z, x: state.x + dx, y: state.y + dy }, natW, natH, frame);
}

/** Change zoom keeping the image point under (px, py) stationary - the
 * frame center for the slider, the pointer for wheel zoom. */
export function applyZoom(
  state: CropState,
  zNext: number,
  natW: number,
  natH: number,
  frame: number,
  px: number = frame / 2,
  py: number = frame / 2,
): CropState {
  const z = Math.min(MAX_ZOOM, Math.max(1, zNext));
  const r = z / state.z;
  return clamp(
    { z, x: px - (px - state.x) * r, y: py - (py - state.y) * r },
    natW,
    natH,
    frame,
  );
}

/** The frame's content as a source rectangle in natural image pixels. */
export function cropSourceRect(
  state: CropState,
  natW: number,
  natH: number,
  frame: number,
): { sx: number; sy: number; side: number } {
  const s = coverScale(natW, natH, frame) * state.z;
  return { sx: -state.x / s, sy: -state.y / s, side: frame / s };
}

// ---------------------------------------------------------------- encoding

export interface IconSource {
  /** Object URL for display; the caller revokes it when done. */
  url: string;
  width: number;
  height: number;
  image: HTMLImageElement;
}

/** Load a picked file for the crop dialog. */
export async function loadIconImage(file: File): Promise<IconSource> {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("That file could not be read as an image."));
      el.src = url;
    });
    if (Math.min(image.naturalWidth, image.naturalHeight) === 0) {
      throw new Error("That file could not be read as an image.");
    }
    return { url, width: image.naturalWidth, height: image.naturalHeight, image };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

/** Encode a square region of the image into the stored icon form. */
export function encodeIconCrop(
  image: HTMLImageElement,
  sx: number,
  sy: number,
  side: number,
): string {
  const canvas = document.createElement("canvas");
  canvas.width = ICON_IMAGE_SIZE;
  canvas.height = ICON_IMAGE_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Icon images are not supported in this browser.");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, sx, sy, side, side, 0, 0, ICON_IMAGE_SIZE, ICON_IMAGE_SIZE);
  let out = canvas.toDataURL("image/webp", 0.85);
  // Browsers without webp encoding return a png data URL instead.
  if (out.length > ICON_MAX_UNITS) out = canvas.toDataURL("image/jpeg", 0.8);
  if (!out.startsWith(ICON_IMAGE_PREFIX) || out.length > ICON_MAX_UNITS) {
    throw new Error("That image could not be shrunk into an icon.");
  }
  return out;
}
