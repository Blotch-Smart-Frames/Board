/**
 * The agenda, a tab of the main navigation. It is a placeholder until the day-by-day view of a
 * person's tickets and calendar events is built, so this checks only that it is reachable and says
 * what it will hold.
 */
import { expect, test } from "../fixtures/test-fixtures";
import { mainNav } from "../fixtures/util";

test.describe("Agenda", () => {
  test("opens from the main navigation", async ({ authenticatedPage: page }) => {
    await mainNav(page).getByRole("link", { name: "Agenda" }).click();

    await expect(page).toHaveURL(/\/agenda$/);
    await expect(page.getByRole("heading", { name: "Agenda" })).toBeVisible();
    await expect(page.getByText("Your upcoming tasks and events will appear here.")).toBeVisible();
  });
});
