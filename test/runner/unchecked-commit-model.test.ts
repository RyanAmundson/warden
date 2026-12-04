import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { emptyIndex, refresh } from "../../src/runner/daemon-state.js";
import { appendEvidence } from "../../src/runner/evidence.js";

const model = resolve(import.meta.dirname, "../../models/daemon/unchecked-commit");

it("replays the daemon's recorded unchecked-commit trace through every declared transition", () => {
  expect(existsSync(model + ".machine.json")).toBe(true);
  expect(existsSync(model + ".trace.json")).toBe(true);
  const table: { transitions: { from: string; event: string; to: string }[] } = JSON.parse(readFileSync(model + ".machine.json", "utf8"));
  const trace: { initial: string; steps: { event: string; state: string }[] } = JSON.parse(readFileSync(model + ".trace.json", "utf8"));
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const project = "unchecked-commit-trace";
  let index = emptyIndex();
  const state = () => index.unchecked.has(commit) ? "flagged" : "clear";
  expect(state()).toBe(trace.initial);
  const observed = new Set<string>();
  for (const { event, state: expected } of trace.steps) {
    const from = state();
    appendEvidence(project, { at: "2026-01-01T00:00:00Z", kind: "commit", trigger: "daemon", status: event, commit });
    index = refresh(index, project);
    expect(state()).toBe(expected);
    observed.add(JSON.stringify([from, event, state()]));
  }
  expect(observed).toEqual(new Set(table.transitions.map(({ from, event, to }) => JSON.stringify([from, event, to]))));
});
