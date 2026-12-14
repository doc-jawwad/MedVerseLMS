import { test, expect, type Page } from "@playwright/test";
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  closeTestNow,
  createMockDraftForE2e,
  deletePublishedTest,
  deleteStudent,
  grantLiveSubscriptionForE2e,
  provisionEnrolledStudent,
  provisionQuestionPoolFixture,
  publishDraftTestViaRpc,
  subjectIdByProductKeyForE2e,
  teardownQuestionPoolFixture,
} from "./fixtures";

// Mock-test student visibility (#43). Synthetic accounts/fixtures only.
// E1 create(mock default)→publish→student groups, E2 formal default,
// E3 class-picker round trip keeps type, E4 SectionLock regression,
// E5 schedule states + year-round + Resume.

async function login(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/(dashboard|admin|mock-test|tests)/);
}
const adminLogin = (page: Page) => login(page, ADMIN_EMAIL, ADMIN_PASSWORD);

async function ensureAdminClassYear1(page: Page) {
  await page.goto("/admin/tests");
  const picker = page.getByRole("heading", { name: "Select a class" });
  const create = page.getByTestId("admin-create-test-link");
  await expect(picker.or(create)).toBeVisible({ timeout: 30_000 });
  if (await picker.isVisible()) {
    await page.getByRole("button", { name: /1st Year/i }).click();
    await expect(create).toBeVisible({ timeout: 30_000 });
  }
}

async function pickSubject(page: Page, name: string | null) {
  const trigger = page.locator("label:has-text('Subject (optional)') + button, label:has-text('Subject (optional)') ~ button").first();
  await trigger.click();
  await page.getByRole("option", { name: name ?? "— Mixed —", exact: true }).click();
}

test.describe("Mock test visibility", () => {
  // dev-server first-compile of admin routes can exceed the 5s default
  test.beforeEach(() => { expect.configure({ timeout: 30_000 }); });

  test("E1+E2+E3 admin create defaults/round trip, then student sees all groups in order", async ({ page, context }) => {
    test.setTimeout(180_000);
    const pool = await provisionQuestionPoolFixture({ questionCount: 3 });
    const student = await provisionEnrolledStudent();
    const sub = await grantLiveSubscriptionForE2e(student.studentId);
    const created: string[] = [];
    try {
      await adminLogin(page);
      await ensureAdminClassYear1(page);

      // E2: generic Tests → Create defaults to Formal.
      await page.goto("/admin/tests");
      await page.getByTestId("admin-create-test-link").click();
      await expect(page.getByRole("heading", { name: "Create test" })).toBeVisible();
      await expect(page.getByTestId("test-type-select")).toContainText("Formal");

      // E3: no class selected → picker → type survives the round trip.
      await context.clearCookies({ name: "medverse_admin_year" });
      await page.goto("/admin/tests/new?type=mock");
      await expect(page.getByRole("heading", { name: "Select a class" })).toBeVisible();
      await page.getByRole("button", { name: /1st Year/i }).click();
      await page.waitForURL(/\/admin\/tests\/new\?.*type=mock/);
      await expect(page.getByRole("heading", { name: "Create mock test" })).toBeVisible();
      await expect(page.getByTestId("test-type-select")).toContainText("Mock");

      // E1: Admin → Mock Tests → Create (3 tests: Block 1, Block 2, Mixed).
      const defs: { title: string; subject: string | null }[] = [
        { title: `MV43 Mixed ${pool.tag}`, subject: null },
        { title: `MV43 Block2 ${pool.tag}`, subject: "Block 2" },
        { title: `MV43 Block1 ${pool.tag}`, subject: "Block 1" },
      ];
      for (const [i, def] of defs.entries()) {
        await page.goto("/admin/mock-tests");
        await page.waitForURL(/\/admin\/tests\?.*type=mock/);
        await expect(page.getByTestId("admin-create-test-link")).toHaveText(/Create mock test/);
        await page.getByTestId("admin-create-test-link").click();
        await expect(page.getByRole("heading", { name: "Create mock test" })).toBeVisible();
        await expect(page.getByTestId("test-type-select")).toContainText("Mock");
        await page.getByPlaceholder("Pathology Weekly Test #04").fill(def.title);
        if (def.subject) await pickSubject(page, def.subject);
        await page.getByRole("button", { name: "Create draft test" }).click();
        await page.waitForURL(/\/admin\/tests\/[0-9a-f-]{36}$/);
        const testId = page.url().split("/").pop()!;
        created.push(testId);
        // Draft: type is editable (not frozen yet) and persisted as mock.
        await expect(page.getByTestId("test-type-select")).toBeEnabled();
        await expect(page.getByTestId("test-type-select")).toContainText("Mock");
        await publishDraftTestViaRpc(pool, testId, pool.questionIds[i]);
      }

      // Admin list shows the Type badge; published test type is frozen.
      await page.goto("/admin/tests?type=mock");
      await expect(page.getByTestId(`test-type-badge-${created[0]}`)).toHaveText("Mock");
      await page.goto(`/admin/tests/${created[0]}`);
      await expect(page.getByTestId("test-type-select")).toBeDisabled();
      await expect(page.getByText("Test type is frozen after publish.")).toBeVisible();

      // Student (live subscription) sees all three groups, Block order then Mixed.
      const sPage = await context.browser()!.newPage({ baseURL: page.url().split("/admin")[0] });
      await login(sPage, student.email, student.password);
      await sPage.goto("/mock-test");
      const groups = sPage.getByTestId("mock-group");
      await expect(groups).toHaveCount(3);
      await expect(groups.nth(0).locator("h2")).toHaveText("Block 1");
      await expect(groups.nth(1).locator("h2")).toHaveText("Block 2");
      await expect(groups.nth(2).locator("h2")).toHaveText("Mixed");
      for (const id of created) {
        await expect(sPage.getByTestId(`mock-row-${id}`)).toBeVisible();
        await expect(sPage.getByTestId(`mock-row-${id}`).getByTestId("mock-action-start")).toBeVisible();
      }
      await sPage.close();
    } finally {
      for (const id of created) await deletePublishedTest(id).catch(() => {});
      await sub.cleanup().catch(() => {});
      await deleteStudent(student.studentId).catch(() => {});
      await teardownQuestionPoolFixture(pool);
    }
  });

  test("E4 unsubscribed student still sees the SectionLock", async ({ page }) => {
    const student = await provisionEnrolledStudent();
    try {
      await login(page, student.email, student.password);
      await page.goto("/mock-test");
      await expect(page.getByText("Mock Tests unlock with a live subscription")).toBeVisible();
      await expect(page.getByTestId("mock-group")).toHaveCount(0);
    } finally {
      await deleteStudent(student.studentId).catch(() => {});
    }
  });

  test("E5 schedule states, year-round mock and Resume", async ({ page }) => {
    test.setTimeout(150_000);
    const pool = await provisionQuestionPoolFixture({ questionCount: 3 });
    const student = await provisionEnrolledStudent();
    const sub = await grantLiveSubscriptionForE2e(student.studentId);
    const hour = 3600_000;
    const mk = async (title: string, opens: number | null, closes: number | null, q: number) => {
      const id = await createMockDraftForE2e(pool, {
        title: `${title} ${pool.tag}`,
        subjectId: null,
        opensAt: opens === null ? null : new Date(Date.now() + opens).toISOString(),
        closesAt: closes === null ? null : new Date(Date.now() + closes).toISOString(),
      });
      await publishDraftTestViaRpc(pool, id, pool.questionIds[q]);
      return id;
    };
    const ids: string[] = [];
    try {
      const upcoming = await mk("MV43 upcoming", hour, 2 * hour, 0);
      const open = await mk("MV43 open", -hour, 2 * hour, 1);
      const yearRound = await mk("MV43 yearround", null, null, 2);
      const elapsed = await mk("MV43 elapsed", -3 * hour, -2 * hour, 0);
      const closedNow = await mk("MV43 closednow", null, null, 1);
      ids.push(upcoming, open, yearRound, elapsed, closedNow);
      await closeTestNow(closedNow);

      await login(page, student.email, student.password);
      await page.goto("/mock-test");
      const row = (id: string) => page.getByTestId(`mock-row-${id}`);
      await expect(row(upcoming).getByTestId("mock-action-not_open")).toBeDisabled();
      await expect(row(open).getByTestId("mock-action-start")).toBeVisible();
      await expect(row(yearRound).getByTestId("mock-action-start")).toBeVisible();
      await expect(row(elapsed).getByTestId("mock-action-closed")).toBeDisabled();
      await expect(row(closedNow).getByTestId("mock-action-closed")).toBeDisabled();

      // Start the open test, then it must show Resume.
      await row(open).getByTestId("mock-action-start").click();
      await page.waitForURL(new RegExp(`/tests/${open}/attempt`));
      await expect(page.getByTestId("option-A")).toBeVisible({ timeout: 30_000 });
      await page.goto("/mock-test");
      await expect(row(open).getByTestId("mock-action-resume")).toBeVisible();
    } finally {
      for (const id of ids) await deletePublishedTest(id).catch(() => {});
      await sub.cleanup().catch(() => {});
      await deleteStudent(student.studentId).catch(() => {});
      await teardownQuestionPoolFixture(pool);
    }
  });
});
