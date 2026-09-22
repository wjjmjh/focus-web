import { expect, test } from "@playwright/test";

/**
 * Scale fixtures + measured budgets (P09). Opt-in: `SCALE=1 npx playwright
 * test e2e/scale.spec.ts`. Budgets are deliberate ceilings — a regression
 * that blows one should fail loudly, not silently degrade.
 */
test.skip(!process.env.SCALE, "scale suite is opt-in (SCALE=1)");

const TASKS = 1000;
const SESSIONS = 5000;

test("board stays responsive with 1k tasks and 5k sessions", async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem("focus:no-sync", "1"));
  await page.goto("/");
  // The dev-only db hook appears once the app module graph has loaded;
  // seeding before that is a setup race, not a performance signal.
  await page.waitForFunction(() => (window as unknown as { __focusDb?: unknown }).__focusDb !== undefined);

  const projectId = await page.evaluate(
    async ({ tasks, sessions }) => {
      type Db = {
        projects: { add(v: unknown): Promise<unknown> };
        tasks: { bulkAdd(v: unknown[]): Promise<unknown> };
        focusSessions: { bulkAdd(v: unknown[]): Promise<unknown> };
      };
      const db = (window as unknown as { __focusDb: Db }).__focusDb;
      const now = new Date().toISOString();
      const pid = crypto.randomUUID();
      await db.projects.add({ id: pid, name: "Scale", createdAt: now, updatedAt: now });
      const statuses = ["backlog", "ready", "focus", "done"];
      const taskRows = Array.from({ length: tasks }, (_, i) => ({
        id: crypto.randomUUID(),
        projectId: pid,
        title: `Task ${i}`,
        status: statuses[i % 4],
        priority: "none",
        tagIds: [],
        sortOrder: `a${i.toString(36).padStart(8, "0")}`,
        createdAt: now,
        updatedAt: now,
        ...(i % 4 === 2 ? { focusPaused: true } : {}),
      }));
      await db.tasks.bulkAdd(taskRows);
      const sessionRows = Array.from({ length: sessions }, (_, i) => {
        const t = taskRows[i % taskRows.length];
        const start = Date.now() - (i + 1) * 3_600_000;
        return {
          id: crypto.randomUUID(),
          taskId: t.id,
          projectId: pid,
          startedAt: new Date(start).toISOString(),
          endedAt: new Date(start + 1_500_000).toISOString(),
          durationMs: 1_500_000,
        };
      });
      await db.focusSessions.bulkAdd(sessionRows);
      return pid;
    },
    { tasks: TASKS, sessions: SESSIONS },
  );

  // Cold board load.
  const t0 = Date.now();
  await page.goto(`/project/${projectId}`);
  await expect(page.getByRole("region", { name: "Backlog column" })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Backlog column" }).getByText("Task 0", { exact: true }),
  ).toBeVisible();
  const boardMs = Date.now() - t0;

  // Search across the full task set.
  const t1 = Date.now();
  await page.getByRole("searchbox", { name: "Search tasks" }).fill("Task 999");
  await expect(page.getByText("Task 999", { exact: true })).toBeVisible();
  const searchMs = Date.now() - t1;

  console.log(`SCALE RESULTS: board=${boardMs}ms search=${searchMs}ms tasks=${TASKS} sessions=${SESSIONS}`);
  expect(boardMs, "cold board load budget").toBeLessThan(10_000);
  expect(searchMs, "search budget").toBeLessThan(3_000);
});
