import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../../db/database";
import {
  setAttachmentStorage,
  type AttachmentStorage,
  type UploadOptions,
} from "../../../services/attachmentService";
import { clearDatabase, seedProject, seedTask } from "../../../test/helpers";
import { useUploads } from "../uploads";

/**
 * The pending row must track the upload by STABLE ID. Progress updates
 * clone the entry (immutable state), so any removal by object reference
 * matches nothing once one progress event has fired - the exact bug where
 * a finished upload's row kept spinning at 100% forever.
 */

class ScriptedStorage implements AttachmentStorage {
  progress?: (fraction: number) => void;
  private resolveSave?: () => void;
  readonly saved = new Promise<void>((r) => (this.resolveSave = r));
  private release?: () => void;

  save(storageKey: string, _file: Blob, opts?: UploadOptions): Promise<{ storageKey: string }> {
    this.progress = opts?.onProgress;
    this.resolveSave?.();
    return new Promise((resolve) => {
      this.release = () => resolve({ storageKey });
    });
  }
  finish(): void {
    this.release?.();
  }
  get(): Promise<Blob> {
    return Promise.resolve(new Blob());
  }
  delete(): Promise<void> {
    return Promise.resolve();
  }
}

let storage: ScriptedStorage;
let taskId: string;

beforeEach(async () => {
  await clearDatabase();
  const project = await seedProject();
  const task = await seedTask(project.id, "Upload target");
  taskId = task.id;
  storage = new ScriptedStorage();
  setAttachmentStorage(storage);
});
afterEach(() => setAttachmentStorage(undefined));

describe("useUploads", () => {
  it("clears the pending row after progress events have replaced the entry", async () => {
    const { result } = renderHook(() => useUploads());
    act(() => {
      result.current.addFiles(taskId, [new File(["x"], "receipt.pdf")], "file");
    });
    await storage.saved;
    // One progress event jumping to 100% - a small file's real shape.
    act(() => storage.progress?.(1));
    expect(result.current.uploading).toHaveLength(1);
    expect(result.current.uploading[0].progress).toBe(1);

    act(() => storage.finish());
    await waitFor(() => expect(result.current.uploading).toHaveLength(0));
    expect(await db.attachments.where("taskId").equals(taskId).count()).toBe(1);
  });

  it("several progress events keep updating one row, then it clears", async () => {
    const { result } = renderHook(() => useUploads());
    act(() => {
      result.current.addFiles(taskId, [new File(["xxxx"], "big.bin")], "file");
    });
    await storage.saved;
    for (const fraction of [0.25, 0.5, 0.75, 1]) {
      act(() => storage.progress?.(fraction));
      expect(result.current.uploading[0].progress).toBe(fraction);
    }
    act(() => storage.finish());
    await waitFor(() => expect(result.current.uploading).toHaveLength(0));
  });

  it("a cancelled upload clears its row silently", async () => {
    const { result } = renderHook(() => useUploads());
    act(() => {
      result.current.addFiles(taskId, [new File(["x"], "nope.bin")], "file");
    });
    await storage.saved;
    act(() => storage.progress?.(0.5));
    act(() => result.current.uploading[0].cancel());
    // The abort rejects addAttachment's in-flight save via the signal; the
    // scripted storage ignores it, so settle the promise as the real XHR's
    // abort handler would.
    act(() => storage.finish());
    await waitFor(() => expect(result.current.uploading).toHaveLength(0));
  });
});
