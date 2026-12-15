# End-to-end test integrity

## Configure the pack

Select **End-to-end test integrity** in the pack catalog. Alternatively, add this entry under `packs` in `.warden/config.yaml` and run `warden compile`.

```yaml
- id: e2e-integrity
  paths: ["**/*"]
```

The pack checks JavaScript and TypeScript under `e2e/` or `playwright/` at any depth. It also checks files with a `.cy`, `.e2e`, `.e2e.spec`, or `.e2e.test` suffix before the extension. Narrow `paths` to exclude suites that deliberately simulate services.

Run `warden packs verify e2e-integrity` to check the examples. Run `warden check --tier boundary --rule e2e-journeys --base main` to check your journeys. All findings are advisory.

## What the checks report

At commit and boundary checks, Warden reports these patterns.

- **Execution** flags focused, skipped, pending, or expected-to-fail tests and suites. The core pack also reports common skip and focus modifiers.
- **Outcome** flags inline `test` and `it` callbacks without a recognized assertion on an observed value. Examples include navigation alone, `expect(true).toBe(true)`, and `expect(value).toBe(value)`. Warden recognizes `expect` matchers, `assert` calls, and Cypress `.should()` chains.
- **Hidden failure** flags catch handlers that do nothing, only log the error, or return constants in a journey.
- **Mock** flags Playwright route fulfillment, aborts, recorded network replay, and `page.setContent()`. It also reports Cypress stubs and response overrides. An intercept that only observes a request can stay.

At the boundary, **Shared steps** compares inline journeys within and across files. It reports both locations when at least two consecutive browser actions match. It ignores formatting, comments, and quote style. A different argument, assertion, or unrelated statement ends the match.

For example, two tests can open the same cart before they check different outcomes. Extract the two common actions. Keep the rest in each test.

```ts
async function openCart(page: Page) {
  await page.goto("/shop");
  await page.getByRole("link", { name: "Cart" }).click();
}

test("shows the total", async ({ page }) => {
  await openCart(page);
  await expect(page.getByTestId("total")).toHaveText("$20");
});

test("removes an item", async ({ page }) => {
  await openCart(page);
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Your cart is empty")).toBeVisible();
});
```

Warden inspects syntax. It doesn't run a browser, follow imported helpers, or prove that an assertion executes. Review findings when helpers perform assertions or a test intentionally handles a failure.
