import { expect, test, type Page } from "@playwright/test";

/**
 * Recurrence UX: the hidden series template is never opened as a task.
 * Series-level settings live on the occurrence panel's series card and in
 * the ghost card's series dialog; content edits fan out through the three
 * scope pills. These tests pin that contract.
 */

function column(page: Page, name: string) {
  return page.getByRole("region", { name: `${name} column` });
}

function panel(page: Page) {
  return page.getByRole("complementary", { name: "Task details" });
}

async function addTask(page: Page, columnName: string, title: string) {
  await column(page, columnName).getByRole("button", { name: "Add task" }).click();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(column(page, columnName).getByText(title)).toBeVisible();
}

/** Opens the task panel and gives the task a schedule. */
async function makeRepeating(page: Page, title: string, freq: "Daily" | "Weekly") {
  await addTask(page, "Backlog", title);
  await column(page, "Backlog").getByText(title).click();
  await panel(page)
    .getByRole("group", { name: "Repeat" })
    .getByRole("button", { name: freq })
    .click();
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

test("a repeating task gets a series card; the template editor is gone", async ({ page }) => {
  await makeRepeating(page, "Water plants", "Weekly");

  // The series card shows the schedule, the tally, and the next date.
  await expect(panel(page).getByText("Repeats every week")).toBeVisible();
  await expect(panel(page).getByText("1 occurrence", { exact: true })).toBeVisible();
  await expect(panel(page).getByLabel("Next occurrence date")).toBeVisible();
  await expect(panel(page).getByRole("group", { name: "Edit scope" })).toBeVisible();

  // The door to the template editor no longer exists.
  await expect(panel(page).getByRole("button", { name: "Open series" })).toHaveCount(0);
});

test("the ghost card opens the series dialog, which manages and deletes the series", async ({
  page,
}) => {
  await makeRepeating(page, "Standup", "Daily");
  await panel(page).getByRole("button", { name: "Close task details" }).click();

  const ghost = page.getByRole("button", { name: /Upcoming: Standup/ });
  await expect(ghost).toBeVisible();
  await ghost.click();

  // A compact series dialog, not a task editor.
  const dialog = page.getByRole("dialog", { name: "Series" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Repeats every day")).toBeVisible();
  await expect(dialog.getByLabel("Next occurrence date")).toBeVisible();
  await expect(dialog.getByLabel("Task title")).toHaveCount(0);

  // The schedule is editable from here.
  await dialog.getByRole("group", { name: "Repeat" }).getByRole("button", { name: "Weekly" }).click();
  await expect(dialog.getByText("Repeats every week")).toBeVisible();

  // Deleting the series takes the occurrence and the ghost with it.
  await dialog.getByRole("button", { name: "Delete series" }).click();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Series" })).toHaveCount(0);
  await expect(column(page, "Backlog").getByText("Standup")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Upcoming: Standup/ })).toHaveCount(0);
});

test("stopping the schedule from the dialog keeps occurrences as normal tasks", async ({
  page,
}) => {
  await makeRepeating(page, "Review inbox", "Daily");
  await panel(page).getByRole("button", { name: "Close task details" }).click();

  await page.getByRole("button", { name: /Upcoming: Review inbox/ }).click();
  const dialog = page.getByRole("dialog", { name: "Series" });
  await dialog.getByRole("group", { name: "Repeat" }).getByRole("button", { name: "None" }).click();

  await expect(page.getByRole("dialog", { name: "Series" })).toHaveCount(0);
  await expect(page.getByText("Series stopped")).toBeVisible();
  // The occurrence survives as a plain task; the ghost is gone.
  await expect(column(page, "Backlog").getByText("Review inbox")).toBeVisible();
  await expect(page.getByRole("button", { name: /Upcoming: Review inbox/ })).toHaveCount(0);
});

test("deleting an occurrence can take the whole series, calendar-style", async ({ page }) => {
  await makeRepeating(page, "Gym", "Weekly");

  await panel(page).getByRole("button", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete task?" });
  await expect(confirm.getByText("Other occurrences in the series are not affected.")).toBeVisible();

  // Ticking the box widens the delete to the whole series.
  await confirm.getByRole("checkbox").check();
  await confirm.getByRole("button", { name: "Delete series" }).click();

  await expect(column(page, "Backlog").getByText("Gym")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Upcoming: Gym/ })).toHaveCount(0);
});

test("a series pauses for a chosen period and resumes early", async ({ page }) => {
  await makeRepeating(page, "Stretch", "Daily");

  // Pause from the series card with a preset.
  await panel(page).getByRole("button", { name: "Pause series..." }).click();
  await panel(page).getByRole("button", { name: "1 week", exact: true }).click();
  await expect(panel(page).getByText(/Paused · resumes/)).toBeVisible();

  // The board's ghost preview carries the paused marker.
  await panel(page).getByRole("button", { name: "Close task details" }).click();
  const ghost = page.getByRole("button", { name: /Upcoming: Stretch/ });
  await expect(ghost).toBeVisible();
  await expect(ghost.getByText("paused", { exact: true })).toBeVisible();

  // The series dialog shows the same state and can resume now.
  await ghost.click();
  const dialog = page.getByRole("dialog", { name: "Series" });
  await expect(dialog.getByText(/Paused · resumes/)).toBeVisible();
  await dialog.getByRole("button", { name: "Resume now" }).click();
  await expect(dialog.getByText(/Paused · resumes/)).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Pause series..." })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /Upcoming: Stretch/ }).getByText("paused")).toHaveCount(
    0,
  );
});

test("the pause chooser cancels cleanly without pausing", async ({ page }) => {
  await makeRepeating(page, "Journal", "Weekly");
  await panel(page).getByRole("button", { name: "Pause series..." }).click();
  await expect(panel(page).getByText("Skipped dates don't pile up", { exact: false })).toBeVisible();
  await panel(page).getByRole("button", { name: "Cancel pausing" }).click();
  await expect(panel(page).getByRole("button", { name: "Pause series..." })).toBeVisible();
  await expect(panel(page).getByText(/Paused · resumes/)).toHaveCount(0);
});

test("the series dialog closes from its close button", async ({ page }) => {
  await makeRepeating(page, "Meditate", "Daily");
  await panel(page).getByRole("button", { name: "Close task details" }).click();
  await page.getByRole("button", { name: /Upcoming: Meditate/ }).click();
  const dialog = page.getByRole("dialog", { name: "Series" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await expect(dialog).toHaveCount(0);
});
