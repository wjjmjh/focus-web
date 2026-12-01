/**
 * Client-side thumbnail generation for media attachments.
 *
 * A small preview is rendered once, at upload time, and stored next to the
 * original so galleries and the Files page never have to pull full-size
 * images or video headers just to paint a tile. Everything here is
 * best-effort: any failure (unsupported codec, headless environment, a
 * corrupt file) yields `undefined` and the UI falls back to the original.
 */

/** Longest edge of a generated thumbnail, in CSS pixels. */
export const THUMBNAIL_EDGE = 320;
const THUMBNAIL_TYPE = "image/webp";
const THUMBNAIL_QUALITY = 0.8;
/** Give up on a video frame after this long (e.g. a codec the browser can't decode). */
const VIDEO_TIMEOUT_MS = 8000;

export async function makeThumbnail(file: Blob): Promise<Blob | undefined> {
  if (typeof document === "undefined") return undefined;
  try {
    if (file.type.startsWith("image/")) return await imageThumbnail(file);
    if (file.type.startsWith("video/")) return await videoThumbnail(file);
  } catch {
    // Fall through: no thumbnail, the original is used instead.
  }
  return undefined;
}

function fit(width: number, height: number): { w: number; h: number } {
  const scale = Math.min(1, THUMBNAIL_EDGE / Math.max(width, height));
  return { w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)) };
}

function encode(
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  width: number,
  height: number,
): Promise<Blob | undefined> {
  const { w, h } = fit(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(undefined);
  draw(ctx, w, h);
  return new Promise((resolve) =>
    canvas.toBlob((blob) => resolve(blob ?? undefined), THUMBNAIL_TYPE, THUMBNAIL_QUALITY),
  );
}

async function imageThumbnail(file: Blob): Promise<Blob | undefined> {
  // Two-step decode: the probe briefly materialises the full-size bitmap to
  // learn its dimensions, then the real decode downscales. Peak memory is
  // therefore one full decode per image - bounded overall because the
  // thumbnail queue runs strictly one at a time (D07).
  const probe = await createImageBitmap(file);
  const { w, h } = fit(probe.width, probe.height);
  let bitmap = probe;
  if (w !== probe.width || h !== probe.height) {
    probe.close();
    bitmap = await createImageBitmap(file, {
      resizeWidth: w,
      resizeHeight: h,
      resizeQuality: "high",
    });
  }
  try {
    return await encode((ctx) => ctx.drawImage(bitmap, 0, 0, w, h), w, h);
  } finally {
    bitmap.close();
  }
}

function videoThumbnail(file: Blob): Promise<Blob | undefined> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = url;

    let done = false;
    const finish = (blob: Blob | undefined) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
      resolve(blob);
    };
    const timer = window.setTimeout(() => finish(undefined), VIDEO_TIMEOUT_MS);

    video.onerror = () => finish(undefined);
    video.onloadedmetadata = () => {
      // A frame a little way in avoids the black first frame many encoders
      // produce, while staying cheap to decode.
      const t = Number.isFinite(video.duration) ? Math.min(1, video.duration * 0.1) : 0;
      video.currentTime = t;
    };
    video.onseeked = () => {
      if (!video.videoWidth || !video.videoHeight) return finish(undefined);
      void encode(
        (ctx, w, h) => ctx.drawImage(video, 0, 0, w, h),
        video.videoWidth,
        video.videoHeight,
      ).then(finish, () => finish(undefined));
    };
  });
}
