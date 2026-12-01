import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachmentStorage, setAttachmentStorage, setCreateUploadXhr } from "../attachmentService";

/**
 * Upload watchdog: 100% progress only means the body left the browser. A
 * request lost between browser and server (dead keep-alive, dropped proxy
 * connection) produces NO event at all - without a watchdog the pending
 * row spins forever. While bytes flow, progress re-arms the clock; once
 * the body is sent, the server gets a fixed window to answer; either
 * silence aborts with a visible, retryable error. A user cancel stays the
 * silent AbortError path.
 */

class FakeXhr {
  upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void; onload?: () => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  status = 0;
  responseText = "";
  aborted = false;
  open(): void {}
  setRequestHeader(): void {}
  send(): void {}
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
}

let xhr: FakeXhr;

beforeEach(() => {
  vi.useFakeTimers();
  xhr = new FakeXhr();
  setAttachmentStorage(undefined); // force a fresh ApiStorage instance
  setCreateUploadXhr(() => xhr as unknown as XMLHttpRequest);
});
afterEach(() => {
  setCreateUploadXhr(undefined);
  setAttachmentStorage(undefined);
  vi.useRealTimers();
});

const save = () => attachmentStorage().save("key-1", new Blob(["bytes"]));

describe("upload watchdog", () => {
  it("rejects when the server never answers after the body was fully sent", async () => {
    const p = save();
    const settled = expect(p).rejects.toThrow(/did not respond/);
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 5 });
    xhr.upload.onload?.(); // body handed over - the 60s response window arms
    await vi.advanceTimersByTimeAsync(61_000);
    await settled;
    expect(xhr.aborted).toBe(true);
  });

  it("rejects a mid-upload stall after two silent minutes", async () => {
    const p = save();
    const settled = expect(p).rejects.toThrow(/stalled/);
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 5 });
    await vi.advanceTimersByTimeAsync(121_000);
    await settled;
    expect(xhr.aborted).toBe(true);
  });

  it("steady progress keeps re-arming the clock: no spurious abort", async () => {
    const p = save();
    for (let i = 1; i <= 5; i++) {
      await vi.advanceTimersByTimeAsync(90_000); // each gap under the stall limit
      xhr.upload.onprogress?.({ lengthComputable: true, loaded: i, total: 5 });
    }
    xhr.upload.onload?.();
    xhr.status = 204;
    xhr.onload?.();
    await expect(p).resolves.toEqual({ storageKey: "key-1" });
    expect(xhr.aborted).toBe(false);
  });

  it("a response arriving inside the window resolves and disarms", async () => {
    const p = save();
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 5 });
    xhr.upload.onload?.();
    await vi.advanceTimersByTimeAsync(30_000);
    xhr.status = 204;
    xhr.onload?.();
    await expect(p).resolves.toEqual({ storageKey: "key-1" });
    await vi.advanceTimersByTimeAsync(120_000); // the dead timer must not abort anything
    expect(xhr.aborted).toBe(false);
  });

  it("a user cancel is still the silent AbortError, not a watchdog failure", async () => {
    const controller = new AbortController();
    const p = attachmentStorage().save("key-1", new Blob(["bytes"]), {
      signal: controller.signal,
    });
    const settled = expect(p).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await settled;
  });

  it("a server rejection surfaces its detail", async () => {
    const p = save();
    const settled = expect(p).rejects.toThrow(/rejected the file: too large/);
    xhr.upload.onload?.();
    xhr.status = 413;
    xhr.responseText = JSON.stringify({ error: "too large" });
    xhr.onload?.();
    await settled;
  });
});
