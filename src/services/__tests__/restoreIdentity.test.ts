import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Installs the sync middleware on db for this test file.
import "../sync";
import { db } from "../../db/database";
import { clearDatabase } from "../../test/helpers";
import { setActiveUser } from "../sync/outbox";
import { setServerAvailable } from "../sync/dispatch";
import { restoreWorkspace, type ImportPreview } from "../backupService";

/**
 * T03: restore activation must be an identifiable, durable operation. A
 * retry after a lost response reuses the SAME activation id (the server
 * then confirms instead of wiping again); a different archive is a new
 * activation with a fresh id.
 */

function previewOf(name: string): ImportPreview {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    data: {
      projects: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          name,
          createdAt: now,
          updatedAt: now,
        },
      ],
      tasks: [],
      tags: [],
      focusSessions: [],
      taskActivities: [],
      attachments: [],
      comments: [],
      settings: [],
    },
    attachmentFiles: {},
    summary: { projects: 1, tasks: 0, attachments: 0, focusSessions: 0 },
  };
}

describe("restore activation identity (T03)", () => {
  beforeEach(async () => {
    localStorage.setItem("focus:no-sync", "1");
    await clearDatabase();
    localStorage.clear(); // clears the no-sync flag; sync paths active
    setActiveUser("restore-user");
    setServerAvailable(true);
  });
  afterEach(() => {
    setServerAvailable(false);
    vi.unstubAllGlobals();
  });

  it("a retry after a lost response reuses the same opId; a new archive gets a fresh one", async () => {
    const opIds: string[] = [];
    let failFirst = true;
    let serverTables: unknown = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, options?: { body?: string }) => {
        const u = String(url);
        if (u.includes("/api/restore")) {
          const body = JSON.parse(options!.body!) as { opId: string; tables: unknown };
          opIds.push(body.opId);
          if (failFirst) {
            failFirst = false;
            // The server committed the activation; only the response died.
            serverTables = body.tables;
            throw new Error("activation committed; response lost");
          }
          serverTables = body.tables;
          return new Response(JSON.stringify({ ok: true, generation: 2 }), { status: 200 });
        }
        // Catch-up traffic reflects the activated workspace.
        return new Response(
          JSON.stringify({ tables: serverTables, cursor: 0, generation: 2 }),
          { status: 200 },
        );
      }),
    );

    const preview = previewOf("Archive A");
    await expect(restoreWorkspace(preview)).rejects.toThrow();
    await restoreWorkspace(preview); // the user retries the same archive
    expect(opIds).toHaveLength(2);
    expect(opIds[0]).toBe(opIds[1]);

    // A different archive is a NEW activation.
    await restoreWorkspace(previewOf("Archive B"));
    expect(opIds).toHaveLength(3);
    expect(opIds[2]).not.toBe(opIds[0]);
    expect(await db.projects.count()).toBe(1);
  });
});
