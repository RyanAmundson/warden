# End-to-end coverage

## Configure the pack

Enable this pack alongside e2e-integrity. Use a trusted project checkout. Boundary checks execute the project's inventory program and tests with the caller's permissions.

```yaml
- id: e2e-coverage
  paths: ["**/*"]
  settings:
    inventory: test/surfaces.mjs
    runner: vitest
    suites: ["test/**/*.e2e.test.ts"]
    journeys: ["opens the cart", "orders a book"]
```

The inventory is a Node program that reads the application's registrations and prints a JSON object. For example, a storefront might return
`{"commands":["import","catalog sync"],"routes":["cart","checkout"]}`.
Use an empty array for a surface the application does not expose. Use `<root>` for a CLI action invoked without arguments. Supply the full names of required journeys, including any enclosing suite names.

Choose `vitest` for a local Vitest installation or `node` for Node's built-in test runner. In your test harness, append one JSON line to the file named by `WARDEN_E2E_EVENTS` after each observed action. Include the runner's test name and the actual argument vector or route. For example, a Playwright helper can record the page after checking the displayed contents.

```js
const route = new URL(page.url()).pathname.slice(1);
const test = expect.getState().currentTestName;
appendFileSync(process.env.WARDEN_E2E_EVENTS, JSON.stringify({ test, route }) + "\n");
```

For a command use `{ test, command: args }` after the child process completes. The longest registered command prefix wins. An observed negative outcome can count, such as a refusal to publish unsigned results.

## What the checks report

At the boundary, Warden fingerprints HEAD and the contents of tracked and unignored files. It runs discovery and executes the suites with fresh, temporary reports. Changing the checkout during execution invalidates the run. Missing configuration, an empty inventory, missing tests, unsuccessful execution, ambiguous names, skipped tests and missing observations are findings.

The check compares observed pages and commands with the inventory and checks each required journey against passing test names and observations. A new registration needs coverage even when the suite was unchanged. A new workflow within an existing page needs its own journey entry. The project owns the inventory and observation helpers. Review them with the tests. These checks do not measure branch coverage or verify every combination of options.
