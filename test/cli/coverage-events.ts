import { appendFileSync } from "node:fs";
import { expect } from "vitest";
import type { Page } from "playwright";

function record(observation: { command: string[] } | { route: string }) {
  const log = process.env.WARDEN_E2E_EVENTS;
  if (log) appendFileSync(log, JSON.stringify({ test: expect.getState().currentTestName, ...observation }) + "\n");
}

export const executed = (command: string[]) => record({ command });

export function visited(page: Page) {
  const path = new URL(page.url()).pathname.slice(1);
  record({ route: path || "overview" });
}
