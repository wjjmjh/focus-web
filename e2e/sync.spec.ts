import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/**
 * Real-stack sync e2e: two browser contexts against a live API + Postgres +
 * object storage (scripts/sync-e2e.sh boots the stack). Covers convergence,
 * the offline queue, and the account boundary - the paths the local-only
 * drag suite deliberately cannot exercise.
 */

const user = () => `e2e-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;

async function gotoHome(page: Page) {
  // Sign-out reloads and SPA route changes can interrupt an in-flight
  // goto (net::ERR_ABORTED / "interrupted by another navigation"). The
  // navigation itself is sound - retry until it lands.
  for (let attempt = 0; ; attempt++) {
    try {
      await page.waitForLoadState("load").catch(() => undefined);
      await page.goto("/");
      return;
    } catch (err) {
      if (attempt >= 3) throw err;
    }
  }
}

async function register(page: Page, username: string, password = "e2e-password-123") {
  await gotoHome(page);
  await page.getByRole("button", { name: /create one/i }).click();
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible({ timeout: 15000 });
}

async function signIn(page: Page, username: string, password = "e2e-password-123") {
  await gotoHome(page);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible({ timeout: 15000 });
}

async function createProject(page: Page, name: string) {
  await page.getByRole("complementary").getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name })).toBeVisible();
}

/** The chip is quiet by default: "synced" is asserted through the state
 * attribute the wrapper always carries, since a healthy engine shows no
 * visible chrome at all. */
async function expectSynced(page: Page, timeout = 40000) {
  await expect(
    page.getByRole("complementary").locator("[data-sync-state]"),
  ).toHaveAttribute("data-sync-state", "synced", { timeout });
}

async function addTask(page: Page, columnName: string, title: string) {
  await page
    .getByRole("region", { name: `${columnName} column` })
    .getByRole("button", { name: "Add task" })
    .click();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("region", { name: `${columnName} column` }).getByText(title),
  ).toBeVisible();
}

test("two devices of one account converge live", async ({ browser }) => {
  const name = user();
  const a = await browser.newContext();
  const b = await browser.newContext();
  const pageA = await a.newPage();
  const pageB = await b.newPage();

  await register(pageA, name);
  await createProject(pageA, "Shared Project");
  await addTask(pageA, "Backlog", "Seen everywhere");

  // Device B signs in and receives the snapshot.
  await signIn(pageB, name);
  await pageB.getByRole("link", { name: /Shared Project/ }).click();
  await expect(pageB.getByText("Seen everywhere")).toBeVisible({ timeout: 15000 });

  // A's next change reaches B through the event stream + delta pull.
  await addTask(pageA, "Ready", "Live update");
  await expect(pageB.getByText("Live update")).toBeVisible({ timeout: 15000 });

  await a.close();
  await b.close();
});

test("offline edits queue and flush on reconnect", async ({ browser }) => {
  const name = user();
  const a: BrowserContext = await browser.newContext();
  const pageA = await a.newPage();
  await register(pageA, name);
  await createProject(pageA, "Offline Project");

  await a.setOffline(true);
  await addTask(pageA, "Backlog", "Queued while offline");
  // The status chip reports the queued work instead of pretending success.
  const chip = pageA.getByRole("complementary").getByRole("button", { name: /Saving|Offline/ });
  await expect(chip).toBeVisible({ timeout: 10000 });

  await a.setOffline(false);
  // Manual "sync now" plus the retry loop both drain the queue.
  await chip.click();
  await expectSynced(pageA);

  // A fresh context proves the server has it, not just the local replica.
  const b = await browser.newContext();
  const pageB = await b.newPage();
  await signIn(pageB, name);
  await pageB.getByRole("link", { name: /Offline Project/ }).click();
  await expect(pageB.getByText("Queued while offline")).toBeVisible({ timeout: 15000 });
  await a.close();
  await b.close();
});

test("pre-restore offline edits replay automatically after a restore (T01 revised)", async ({
  browser,
}) => {
  // Fully hands-off recovery may ride the 30s retry timer when the event
  // stream is slow to reconnect; give the whole scenario room.
  test.setTimeout(120_000);
  const name = user();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await register(page, name);
  await createProject(page, "Before");
  await expectSynced(page);

  // Work made while THIS device is offline...
  await ctx.setOffline(true);
  await createProject(page, "Offline Work");
  await addTask(page, "Backlog", "Pre-restore task");

  // ...while a restore replaces the workspace from another device.
  const ctx2 = await browser.newContext();
  const page2 = await ctx2.newPage();
  await signIn(page2, name);
  const restored = await page2.evaluate(async () => {
    const now = new Date().toISOString();
    const res = await fetch("/api/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tables: {
          projects: [{ id: crypto.randomUUID(), name: "Restored", createdAt: now, updatedAt: now }],
        },
        files: [],
        opId: crypto.randomUUID(),
      }),
    });
    return (await res.json()) as { ok: boolean };
  });
  expect(restored.ok).toBe(true);

  // Reconnect: the device adopts the restore AND replays its queued work
  // on its own - nothing parked, nothing to click, no error surface.
  await ctx.setOffline(false);
  await expectSynced(page, 60000);
  await expect(page.getByText(/needs? attention/)).toHaveCount(0);

  // The replayed work reached the server: a third, fresh context sees it
  // alongside the restored workspace.
  const ctx3 = await browser.newContext();
  const page3 = await ctx3.newPage();
  await signIn(page3, name);
  await expect(page3.getByText("Restored").first()).toBeVisible({ timeout: 15000 });
  await expect(page3.getByText("Offline Work").first()).toBeVisible({ timeout: 15000 });

  // The quiet paper trail exists on the replaying device.
  await page.goto("/settings");
  await expect(page.getByText(/replayed after a workspace restore/)).toBeVisible();

  await ctx.close();
  await ctx2.close();
  await ctx3.close();
});

test("switching accounts never leaks the previous account's data", async ({ browser }) => {
  const alice = user();
  const bob = user();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();

  await register(page, alice);
  await createProject(page, "Alice Secrets");

  // Sign out (keep cache) and register a different account in the same tab.
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Sign out" }).click();
  await register(page, bob);

  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
  await expect(page.getByText("Alice Secrets")).toHaveCount(0);

  // And alice still has her workspace intact.
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Sign out" }).click();
  await signIn(page, alice);
  await expect(page.getByText("Alice Secrets").first()).toBeVisible();
  await ctx.close();
});

test("two tabs of one account survive a restore: adoption + new work syncs (U01)", async ({
  browser,
}) => {
  const name = user();
  const ctx = await browser.newContext();
  const tabA = await ctx.newPage();
  const tabB = await ctx.newPage(); // same profile: shared IndexedDB + cookies

  await register(tabA, name);
  await createProject(tabA, "Before Restore");
  await tabB.goto("/");
  await expect(tabB.getByText("Before Restore").first()).toBeVisible({ timeout: 15000 });

  // Tab A activates a server-side restore (as the backup UI would).
  const restored = await tabA.evaluate(async () => {
    const now = new Date().toISOString();
    const pid = crypto.randomUUID();
    const res = await fetch("/api/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tables: {
          projects: [{ id: pid, name: "Replacement", createdAt: now, updatedAt: now }],
        },
        files: [],
        opId: crypto.randomUUID(),
      }),
    });
    return (await res.json()) as { ok: boolean; generation: number };
  });
  expect(restored.ok).toBe(true);

  // Both tabs adopt the replacement via SSE-triggered catch-up: the old
  // project disappears, the restored one appears - in tab B too.
  await expect(tabB.getByText("Replacement").first()).toBeVisible({ timeout: 20000 });
  await expect(tabB.getByText("Before Restore")).toHaveCount(0, { timeout: 20000 });

  // Tab B's NEW work after adoption must sync under the new generation -
  // never stick as unsendable or get misclassified as pre-restore work.
  await tabB.getByRole("link", { name: /Replacement/ }).click();
  await addTask(tabB, "Backlog", "Post-restore work");
  await expectSynced(tabB);
  // Nothing was refused (no "needs attention" chip, no refusal toast).
  await expect(tabB.getByText(/needs? attention/)).toHaveCount(0);

  // And it reaches the other tab through the server.
  await tabA.getByRole("link", { name: /Replacement/ }).click();
  await expect(tabA.getByText("Post-restore work")).toBeVisible({ timeout: 20000 });
  await ctx.close();
});

test("a delayed delta released after newer state cannot roll a tab back (Z01)", async ({
  browser,
}) => {
  const name = user();
  const ctx = await browser.newContext();
  const tabA = await ctx.newPage();
  const tabB = await ctx.newPage();

  await register(tabA, name);
  await createProject(tabA, "Ordering Project");
  await addTask(tabA, "Backlog", "subject v1");
  await tabB.goto("/");
  await tabB.getByRole("link", { name: /Ordering Project/ }).click();
  await expect(tabB.getByText("subject v1")).toBeVisible({ timeout: 15000 });

  // Trap tab A's next delta request: capture the server's response bytes
  // immediately, but do not deliver them until released.
  let releaseStale: (() => Promise<void>) | undefined;
  let armed = false;
  await tabA.route("**/api/sync/changes*", async (route) => {
    if (!armed || releaseStale) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const body = await response.text();
    releaseStale = async () => {
      await route.fulfill({ status: response.status(), contentType: "application/json", body });
    };
  });

  const renameIn = async (page: Page, from: string, to: string) => {
    await page.getByText(from, { exact: true }).click();
    const title = page.getByLabel("Task title");
    await title.fill(to);
    await title.blur();
    await page.keyboard.press("Escape");
    await expectSynced(page);
  };

  // Update variant: A's trapped delta carries "v2"; B then advances to "v3".
  armed = true;
  await renameIn(tabB, "subject v1", "subject v2");
  await expect
    .poll(() => releaseStale !== undefined, { timeout: 20000 })
    .toBe(true);
  await renameIn(tabB, "subject v2", "subject v3");
  await expect(tabA.getByText("subject v3")).toBeVisible({ timeout: 20000 }); // shared replica
  await releaseStale!(); // stale body arrives last
  await tabA.waitForTimeout(1500); // give the stale application a chance to do harm
  await expect(tabA.getByText("subject v3")).toBeVisible();
  await expect(tabA.getByText("subject v2", { exact: true })).toHaveCount(0);

  // Delete variant: A's trapped delta carries a rename; B then deletes.
  armed = false;
  releaseStale = undefined;
  armed = true;
  await renameIn(tabB, "subject v3", "subject v4");
  await expect
    .poll(() => releaseStale !== undefined, { timeout: 20000 })
    .toBe(true);
  // Delete via the task panel in tab B.
  await tabB.getByText("subject v4", { exact: true }).click();
  await tabB.getByRole("button", { name: "Delete", exact: true }).click();
  await tabB.getByRole("dialog").getByRole("button", { name: "Delete task" }).click();
  await expect(tabB.getByText(/subject v/)).toHaveCount(0, { timeout: 20000 });
  await expect(tabA.getByText(/subject v/)).toHaveCount(0, { timeout: 20000 });
  await releaseStale!();
  await tabA.waitForTimeout(1500);
  await expect(tabA.getByText(/subject v/)).toHaveCount(0);
  await expectSynced(tabA);
  await ctx.close();
});

test("snapshot completion after newer state keeps the shared cursor monotonic (AA01)", async ({
  browser,
}) => {
  const name = user();
  const ctx = await browser.newContext();
  const tabA = await ctx.newPage();
  const tabB = await ctx.newPage();

  await register(tabA, name);
  await createProject(tabA, "Boundary Project");
  await addTask(tabA, "Backlog", "boundary v1");
  await tabB.goto("/");
  await tabB.getByRole("link", { name: /Boundary Project/ }).click();
  await expect(tabB.getByText("boundary v1")).toBeVisible({ timeout: 15000 });

  // Reads the committed `_meta` boundary through raw IndexedDB: the sync
  // suite runs the production build, which exposes no dev db handle.
  const sharedCursor = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const open = indexedDB.open("focus-manager");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const idb = open.result;
            const tx = idb.transaction("_meta", "readonly");
            const req = tx.objectStore("_meta").getAll();
            req.onerror = () => reject(req.error);
            req.onsuccess = () => {
              const rows = req.result as { key: string; value: unknown }[];
              idb.close();
              resolve(
                Math.max(
                  0,
                  ...rows
                    .filter((r) => r.key.startsWith("cursor:"))
                    .map((r) => Number(r.value) || 0),
                ),
              );
            };
          };
        }),
    );

  // While armed, tab A cannot use deltas (forced onto the snapshot path),
  // and its first snapshot response is captured but held undelivered.
  let armed = false;
  let releaseSnapshot: (() => Promise<void>) | undefined;
  await tabA.route("**/api/sync/changes*", async (route) => {
    if (armed) await route.fulfill({ status: 500, body: "e2e: forced snapshot path" });
    else await route.continue();
  });
  await tabA.route("**/api/sync/snapshot*", async (route) => {
    if (!armed || releaseSnapshot) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const body = await response.text();
    releaseSnapshot = async () => {
      await route.fulfill({ status: response.status(), contentType: "application/json", body });
    };
  });

  const renameIn = async (page: Page, from: string, to: string) => {
    await page.getByText(from, { exact: true }).click();
    const title = page.getByLabel("Task title");
    await title.fill(to);
    await title.blur();
    await page.keyboard.press("Escape");
    await expectSynced(page);
  };

  // Tab B's edit makes the server signal tab A, whose catch-up now traps a
  // snapshot carrying "v2" at that moment's cursor.
  armed = true;
  await renameIn(tabB, "boundary v1", "boundary v2");
  await expect
    .poll(() => releaseSnapshot !== undefined, { timeout: 20000 })
    .toBe(true);
  // Tab B advances the SHARED replica and cursor past the held snapshot.
  await renameIn(tabB, "boundary v2", "boundary v3");
  await expect(tabA.getByText("boundary v3")).toBeVisible({ timeout: 20000 });
  const before = await sharedCursor(tabA);
  expect(before).toBeGreaterThan(0);

  // Snapshot completion runs only now, after the newer state committed. It
  // must publish nothing: neither the replica nor the shared boundary may
  // move backwards to the snapshot's cursor.
  await releaseSnapshot!();
  armed = false;
  await tabA.waitForTimeout(1500);
  await expect(tabA.getByText("boundary v3")).toBeVisible();
  await expect(tabA.getByText("boundary v2", { exact: true })).toHaveCount(0);
  expect(await sharedCursor(tabA)).toBeGreaterThanOrEqual(before);

  // And the boundary survives a full reload: the fresh boot's catch-up
  // starts from the committed cursor, not a rolled-back one.
  await gotoHome(tabA);
  await tabA.getByRole("link", { name: /Boundary Project/ }).click();
  await expect(tabA.getByText("boundary v3")).toBeVisible({ timeout: 20000 });
  await expect(tabA.getByText("boundary v2", { exact: true })).toHaveCount(0);
  expect(await sharedCursor(tabA)).toBeGreaterThanOrEqual(before);
  await ctx.close();
});
