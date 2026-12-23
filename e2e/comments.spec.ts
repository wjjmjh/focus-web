import { expect, test, type Page } from "@playwright/test";

/**
 * Task comments: post, edit, delete from the task panel. File uploads need
 * the real storage API, so they are covered by unit tests; these flows pin
 * the thread UI itself.
 */

function column(page: Page, name: string) {
  return page.getByRole("region", { name: `${name} column` });
}

function panel(page: Page) {
  return page.getByRole("complementary", { name: "Task details" });
}

async function openTask(page: Page, title: string) {
  await column(page, "Backlog").getByRole("button", { name: "Add task" }).click();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await column(page, "Backlog").getByText(title).click();
  await expect(panel(page)).toBeVisible();
}

/**
 * Hover-revealed actions: a re-render right after posting can invalidate a
 * just-applied hover (a real mouse re-fires on movement), so hover and
 * click retry together.
 */
async function commentAction(page: Page, text: string, action: string) {
  await expect(async () => {
    await panel(page).getByText(text).hover();
    await panel(page).getByRole("button", { name: action }).click({ timeout: 1000 });
  }).toPass();
}

async function postComment(page: Page, text: string) {
  await panel(page).getByLabel("New comment").fill(text);
  await panel(page).getByRole("button", { name: "Comment", exact: true }).click();
  await expect(panel(page).getByText(text)).toBeVisible();
}

const pageErrors: string[] = [];

test.afterEach(() => {
  expect(pageErrors, `uncaught page errors: ${pageErrors.join("; ")}`).toEqual([]);
});

test.beforeEach(async ({ page }) => {
  pageErrors.length = 0;
  page.on("pageerror", (err) => pageErrors.push(err.message));
  await page.addInitScript(() => {
    localStorage.setItem("focus:no-sync", "1");
  });
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("focus-manager"));
  await page.reload();
  await page.getByRole("complementary").getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Name", { exact: true }).fill("E2E Project");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "E2E Project" })).toBeVisible();
});

test("a comment posts, shows its author and time, and bumps the count", async ({ page }) => {
  await openTask(page, "Discuss rollout");

  await expect(panel(page).getByText("Comments", { exact: true })).toBeVisible();
  await postComment(page, "Shipping on Friday.");

  await expect(panel(page).getByText("Comments (1)")).toBeVisible();
  await expect(panel(page).getByText("You", { exact: true })).toBeVisible();
  await expect(panel(page).getByText("just now")).toBeVisible();
  // The composer cleared and is ready for the next one.
  await expect(panel(page).getByLabel("New comment")).toHaveValue("");

  // Ctrl+Enter posts too.
  await panel(page).getByLabel("New comment").fill("Second thought.");
  await panel(page).getByLabel("New comment").press("Control+Enter");
  await expect(panel(page).getByText("Second thought.")).toBeVisible();
  await expect(panel(page).getByText("Comments (2)")).toBeVisible();
});

test("a comment can be edited in place and shows the edited marker", async ({ page }) => {
  await openTask(page, "Notes");
  await postComment(page, "tpyo everywhere");

  await commentAction(page, "tpyo everywhere", "Edit comment");
  await panel(page).getByLabel("Edit comment text").fill("typo fixed");
  await panel(page).getByRole("button", { name: "Save" }).click();

  await expect(panel(page).getByText("typo fixed")).toBeVisible();
  await expect(panel(page).getByText("(edited)")).toBeVisible();
  await expect(panel(page).getByText("tpyo everywhere")).toHaveCount(0);
});

test("deleting a comment asks inline and removes it", async ({ page }) => {
  await openTask(page, "Cleanup");
  await postComment(page, "Temporary remark");

  await commentAction(page, "Temporary remark", "Delete comment");
  await expect(panel(page).getByText("Delete this comment?")).toBeVisible();

  // Cancel keeps it.
  await panel(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(panel(page).getByText("Temporary remark")).toBeVisible();

  // Confirm removes it and the count label resets.
  await commentAction(page, "Temporary remark", "Delete comment");
  await panel(page).getByRole("button", { name: "Confirm comment deletion" }).click();
  await expect(panel(page).getByText("Temporary remark")).toHaveCount(0);
  await expect(panel(page).getByText("Comments (1)")).toHaveCount(0);
});

test("an empty comment cannot be posted", async ({ page }) => {
  await openTask(page, "Strict");
  await expect(panel(page).getByRole("button", { name: "Comment", exact: true })).toBeDisabled();
  await panel(page).getByLabel("New comment").fill("   ");
  await expect(panel(page).getByRole("button", { name: "Comment", exact: true })).toBeDisabled();
});
