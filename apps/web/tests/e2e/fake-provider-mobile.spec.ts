import { expect, test, type Locator } from "@playwright/test";

// Supply an authenticated admin storage state for the local test app.
const adminState = process.env.FAKE_PROVIDER_ADMIN_STATE;
test.skip(!adminState, "Requires a local Fake Provider admin session");
test.use({ storageState: adminState });

async function contentWidth(container: Locator) {
	return container.evaluate(element => {
		const style = getComputedStyle(element);
		return element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
	});
}

async function expectFullWidth(control: Locator, width: number) {
	await expect(control).toBeVisible();
	const bounds = await control.boundingBox();
	expect(Math.abs(bounds!.width - width)).toBeLessThanOrEqual(1);
	expect(bounds!.height).toBeGreaterThanOrEqual(40);
}

test("Fake Provider controls fill their mobile rows", async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 844 });
	await page.route("**/api/internal/fake-provider/simulate", async route => {
		const request = route.request();
		if (request.method() !== "POST" || request.postDataJSON()?.action !== "activity") {
			return route.continue();
		}
		const data = ["test/alpha", "test/beta"].map((model, index) => ({
			model, operation: "chat.completions", stream: true, status: 200,
			started: Date.UTC(2026, 0, 1, 12, index), durationMs: 500, firstMs: 100,
			outputTokens: 9, cancelled: false,
		}));
		await route.fulfill({ json: { data } });
	});
	await page.goto("/settings/provider/hub?demo=fake");
	const main = page.getByRole("main");
	const request = main.getByRole("region", { name: "Test request" });
	const response = request.getByRole("combobox", { name: "Response" });
	await expect(response).toBeVisible();
	const activity = main.getByRole("region", { name: "Chat simulations" });
	const filter = activity.getByRole("combobox");
	await expect(filter).toBeVisible();

	for (const width of [320, 375, 390, 430]) {
		await test.step(`${width}px`, async () => {
			await page.setViewportSize({ width, height: 844 });
			const outer = await request.evaluate(element => element.offsetWidth);
			const inner = await contentWidth(request);
			await expectFullWidth(main.getByRole("combobox", { name: "Model", exact: true }).and(page.locator("button:not([data-slot=select-trigger])")), outer);
			await expectFullWidth(main.getByRole("combobox", { name: "Service tier" }), outer);
			await expectFullWidth(request.getByRole("combobox", { name: "Operation" }), inner);
			await expectFullWidth(response, inner);
			await expectFullWidth(filter, await contentWidth(activity));
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
		});
	}
	await filter.click();
	await page.getByRole("option", { name: "test/beta" }).click();
	await expect(activity.getByRole("table")).toContainText("test/beta");
	await expect(activity.getByRole("table")).not.toContainText("test/alpha");
	await response.click();
	await page.getByRole("option", { name: "429 · Rate limit" }).click();
	await expect(response).toHaveText(/429/);
});
