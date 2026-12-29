import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { readLock } from "../../src/compiler/lock.js";
import { loadRecords } from "../../src/records/load.js";
import { guardrailTampering, ruleSets, widens } from "../../src/runner/tamper-lock.js";

describe("path widening", () => {
  it("adding a brace member widens a glob", () => {
    expect(widens("src/{a,b}/**", "src/{a}/**")).toBe(true);
    expect(widens("src/{a}/**", "src/{a,b}/**")).toBe(false);
  });

  it("adding a brace member to a negated glob narrows it, and removing one widens it", () => {
    expect(widens("!**/{sources/**,test/**}", "!**/{sources/**}")).toBe(false);
    expect(widens("!**/{sources/**}", "!**/{sources/**,test/**}")).toBe(true);
  });

  it("compares each glob of a Practice and config pair on its own", () => {
    expect(widens("!**/{sources/**} & src/{a,b}/**", "!**/{sources/**} & src/{a}/**")).toBe(true);
    expect(widens("!**/{sources/**,x/**} & src/{a,b}/**", "!**/{sources/**} & src/{a}/**")).toBe(false);
  });
});

it("recognizes dropping one constraint from an intersection but refuses a narrower replacement", () => {
  const original = "!**/bridges/** & src/**/*.js";
  expect(widens("src/**/*.js", original)).toBe(true);
  expect(widens("src/views/**/*.js", original)).toBe(false);
  expect(widens(original, "src/**/*.js")).toBe(false);
});

it("accepts additional syntax restrictions only while every existing restriction stays intact", async () => {
  const root = resolve(import.meta.dirname, "../..");
  const set = await loadRecords(root, root);
  const lock = readLock(root);
  const id = "declarative-ui-subscribe-in-effect";
  const rule = lock.guardrails[id];
  if (!rule) throw new Error("Missing UI subscription rule");
  const first = { selector: "CallExpression[callee.name='subscribe']" };
  const second = { selector: "CallExpression[callee.property.value='subscribe']" };
  const assess = (options: unknown[], implementation = rule.implementation) => {
    const before = { ...lock, guardrails: { [id]: { ...rule, implementation, options: [first] } } };
    const after = { ...lock, guardrails: { [id]: { ...rule, implementation, options } } };
    return guardrailTampering({ root, before, lock: after }, ruleSets(set, root, before));
  };
  expect(assess([first, second])).toEqual([]);
  expect(assess([second])).toMatchObject([{ detail: "loosened" }]);
  expect(assess([])).toMatchObject([{ detail: "loosened" }]);
  expect(assess([first, second], "eslint:no-restricted-imports")).toMatchObject([{ detail: "loosened" }]);
});
