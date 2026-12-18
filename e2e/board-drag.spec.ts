import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Real mouse drag with intermediate steps, like a human. Waits for the drag
 * overlay to appear and then fully tear down - Playwright can otherwise start
 * the next drag while dnd-kit is still finishing this one, which no human is
 * fast enough to do.
 */
/** boundingBox once two consecutive reads agree - cards animate after drops. */
async function stableBox(locator: Locator) {
  let prev = await locator.boundingBox();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const next = await locator.boundingBox();
    if (prev && next && prev.x === next.x && prev.y === next.y) return next;
    prev = next;
  }
  return prev!;
}

async function drag(page: Page, from: Locator, to: Locator, steps = 15) {
  const a = await stableBox(from);
  const b = await stableBox(to);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps });
  await page.getByTestId("drag-overlay").waitFor({ state: "visible" });
  await page.mouse.up();
  await page.getByTestId("drag-overlay").waitFor({ state: "detached" });
}

function column(page: Page, name: string) {
  return page.getByRole("region", { name: `${name} column` });
}

/** The card title node inside a specific column - unambiguous drag handle. */
function card(page: Page, columnName: string, title: string) {
  return column(page, columnName).locator("p").filter({ hasText: title }).first();
}

async function addTask(page: Page, columnName: string, title: string) {
  await column(page, columnName).getByRole("button", { name: "Add task" }).click();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(column(page, columnName).getByText(title)).toBeVisible();
}

const pageErrors: string[] = [];

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) {
    const log = await page.evaluate(() => (window as unknown as { __dndLog?: unknown[] }).__dndLog);
    console.log("DND LOG:", JSON.stringify(log));
  }
  // An uncaught page exception fails the test even when assertions passed:
  // silent crashes must not ride green builds.
  expect(pageErrors, `uncaught page errors: ${pageErrors.join("; ")}`).toEqual([]);
});

test.beforeEach(async ({ page }) => {
  pageErrors.length = 0;
  page.on("pageerror", (err) => pageErrors.push(err.message));
  await page.addInitScript(() => {
    // Never sync test workspaces with a real storage server.
    localStorage.setItem("focus:no-sync", "1");
    const log: unknown[] = [];
    (window as unknown as { __dndLog: unknown[] }).__dndLog = log;
    const describe = (e: PointerEvent) => [
      Math.round(e.clientX),
      Math.round(e.clientY),
      ((e.target as HTMLElement)?.textContent ?? "").slice(0, 25),
    ];
    window.addEventListener("pointerdown", (e) => log.push(["pdown", ...describe(e)]), true);
    window.addEventListener("pointerup", (e) => log.push(["pup", ...describe(e)]), true);
    let moves = 0;
    window.addEventListener(
      "pointermove",
      (e) => {
        if (e.buttons > 0 && moves++ % 5 === 0) log.push(["pmove", ...describe(e)]);
      },
      true,
    );
  });
  await page.goto("/");
  // Fresh workspace per test.
  await page.evaluate(() => indexedDB.deleteDatabase("focus-manager"));
  await page.reload();
  await page
    .getByRole("complementary")
    .getByRole("button", { name: "New project" })
    .click();
  await page.getByLabel("Name", { exact: true }).fill("E2E Project");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "E2E Project" })).toBeVisible();
});

test("drag Backlog → Ready persists across reload", async ({ page }) => {
  await addTask(page, "Backlog", "Move me");
  await drag(page, card(page, "Backlog", "Move me"), column(page, "Ready"));
  await expect(column(page, "Ready").getByText("Move me")).toBeVisible();

  await page.reload();
  await expect(column(page, "Ready").getByText("Move me")).toBeVisible();
  await expect(column(page, "Backlog").getByText("Move me")).not.toBeVisible();
});

test("drag into Focus starts the timer and survives reload", async ({ page }) => {
  await addTask(page, "Ready", "Deep work");
  await drag(page, card(page, "Ready", "Deep work"), column(page, "Focus"));

  await expect(column(page, "Focus").getByText("Deep work")).toBeVisible();
  // The card shows a running timer once the session is committed.
  await expect(column(page, "Focus").getByTestId("live-focus-time")).toBeVisible();

  await page.reload();
  await expect(column(page, "Focus").getByText("Deep work")).toBeVisible();
  await expect(column(page, "Focus").getByTestId("live-focus-time")).toBeVisible();
});

test("several tasks can be focused at once, each with its own timer", async ({ page }) => {
  await addTask(page, "Ready", "First focus");
  await addTask(page, "Ready", "Second focus");
  await drag(page, card(page, "Ready", "First focus"), column(page, "Focus"));
  await expect(column(page, "Focus").getByText("First focus")).toBeVisible();
  // The card timer appears once the focus session is committed - the board is
  // settled and safe to drag again (a human can't re-grab faster than this).
  await expect(column(page, "Focus").getByTestId("live-focus-time")).toBeVisible();

  await drag(page, card(page, "Ready", "Second focus"), column(page, "Focus"));

  await expect(column(page, "Focus").getByText("First focus")).toBeVisible();
  await expect(column(page, "Focus").getByText("Second focus")).toBeVisible();
  await expect(column(page, "Focus").getByTestId("live-focus-time")).toHaveCount(2);

  // Both survive a reload with running sessions.
  await page.reload();
  await expect(column(page, "Focus").getByText("First focus")).toBeVisible();
  await expect(column(page, "Focus").getByText("Second focus")).toBeVisible();

  // Completing one leaves the other focused.
  await drag(page, card(page, "Focus", "First focus"), column(page, "Done"));
  await expect(column(page, "Done").getByText("First focus")).toBeVisible();
  await expect(column(page, "Focus").getByText("Second focus")).toBeVisible();
  await expect(column(page, "Focus").getByTestId("live-focus-time")).toHaveCount(1);
});

test("same-column reorder persists", async ({ page }) => {
  await addTask(page, "Ready", "Alpha");
  await addTask(page, "Ready", "Beta");
  await addTask(page, "Ready", "Gamma");

  // Drag Gamma onto Alpha (top position).
  await drag(page, card(page, "Ready", "Gamma"), card(page, "Ready", "Alpha"));

  const titles = () =>
    column(page, "Ready")
      .locator("p")
      .filter({ hasText: /^(Alpha|Beta|Gamma)$/ })
      .allTextContents();
  await expect.poll(titles).toEqual(["Gamma", "Alpha", "Beta"]);

  await page.reload();
  await expect.poll(titles).toEqual(["Gamma", "Alpha", "Beta"]);
});

test("drag Focus → Done stops the timer and celebrates", async ({ page }) => {
  await addTask(page, "Ready", "Ship it");
  await drag(page, card(page, "Ready", "Ship it"), column(page, "Focus"));
  await expect(column(page, "Focus").getByTestId("live-focus-time")).toBeVisible();

  await drag(page, card(page, "Focus", "Ship it"), column(page, "Done"));
  await expect(column(page, "Done").getByText("Ship it")).toBeVisible();
  await expect(page.getByTestId("live-focus-time")).toHaveCount(0);
});

test("sidebar projects reorder by drag and persist", async ({ page }) => {
  // Two more projects: "E2E Project" from setup makes three.
  for (const name of ["Second", "Third"]) {
    await page.getByRole("complementary").getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name })).toBeVisible();
  }
  const sidebar = page.getByRole("complementary");
  const row = (name: string) => sidebar.getByRole("link", { name });
  const names = () =>
    sidebar
      .getByRole("link")
      .filter({ hasText: /^(E2E Project|Second|Third)/ })
      .allTextContents();
  // Alphabetical before any drag.
  await expect.poll(names).toEqual(["E2E Project", "Second", "Third"]);

  // Park on Second's board so a stray navigation is detectable.
  await row("Second").click();
  await expect(page.getByRole("heading", { name: "Second" })).toBeVisible();

  await drag(page, row("Third"), row("E2E Project"));
  await expect.poll(names).toEqual(["Third", "E2E Project", "Second"]);

  // The drag's trailing click must not have navigated to Third's board.
  await expect(page.getByRole("heading", { name: "Second" })).toBeVisible();

  // One more move touches only the moved project and survives a reload.
  await drag(page, row("Second"), row("E2E Project"));
  await expect.poll(names).toEqual(["Third", "Second", "E2E Project"]);
  await page.reload();
  await expect.poll(names).toEqual(["Third", "Second", "E2E Project"]);
});
