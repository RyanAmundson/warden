import { retainedEvidenceReader } from "../../src/runner/evidence-reader.js";
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOOP_TAIL_BYTES, ROTATE_BYTES, appendEvidence, evidenceFile, evidenceProjects, previousEvidenceFile, readEvidence, readEvidenceTail, withInputEvidence } from "../../src/runner/evidence.js";

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "warden-evidence-"));
  vi.stubEnv("WARDEN_HOME", home);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const pad = (project: string): void => {
  truncateSync(evidenceFile(project), ROTATE_BYTES - 1);
  appendFileSync(evidenceFile(project), "\n");
};

describe("evidence", () => {
  it("reuses retained events across reads and appends, then reconciles rotation and replacement", () => {
    const retain = retainedEvidenceReader();
    const file = evidenceFile("p");
    const add = (detail: string) => appendEvidence("p", { at: "t", kind: "fired", detail });
    add("first");
    const first = retain("p");
    expect(retain("p").events).toBe(first.events);
    const partial = JSON.stringify({ at: "t", kind: "fired", detail: "second" });
    appendFileSync(file, partial.slice(0, -1));
    expect(retain("p").events).toEqual(first.events);
    appendFileSync(file, "}\n");
    const appended = retain("p");
    expect(appended.delta?.events.map(({ detail }) => detail)).toEqual(["second"]);
    expect(appended.events[0]).toBe(first.events[0]);
    renameSync(file, previousEvidenceFile("p"));
    add("third");
    expect(retain("p").events.map(({ detail }) => detail)).toEqual(["first", "second", "third"]);
    const replacement = `${file}.tmp`;
    writeFileSync(replacement, `${JSON.stringify({ at: "t", kind: "fired", detail: "replacement" })}\n`);
    renameSync(replacement, file);
    rmSync(previousEvidenceFile("p"));
    const replacementSnapshot = retain("p");
    expect(replacementSnapshot.events.map(({ detail }) => detail)).toEqual(["replacement"]);
  });

  it("reads without retaining history for a project that the dashboard stopped tracking", () => {
    const retain = retainedEvidenceReader();
    appendEvidence("p", { at: "t", kind: "fired", detail: "one" });
    const original = retain("p");
    retain.forget("p");
    const detached = retain("p", false);
    expect(detached.events).toEqual(original.events);
    expect(detached.events).not.toBe(original.events);
    expect(retain("p", false).events).not.toBe(detached.events);
    const attached = retain("p");
    expect(retain("p").events).toBe(attached.events);
  });
  it("a full Evidence file moves aside before the next append, so a project keeps at most two files of history", () => {
    appendEvidence("p", { at: "t", kind: "fired", detail: "one" });
    pad("p");
    appendEvidence("p", { at: "t", kind: "fired", detail: "two" });
    expect(statSync(previousEvidenceFile("p")).size).toBe(ROTATE_BYTES);
    expect(readEvidence("p").map((e) => e.detail)).toEqual(["one", "two"]);
    pad("p");
    appendEvidence("p", { at: "t", kind: "fired", detail: "three" });
    expect(readEvidence("p").map((e) => e.detail)).toEqual(["two", "three"]);
    expect(statSync(evidenceFile("p")).size).toBeLessThan(100);
  });

  it("a tail read returns only the whole lines in its last bytes, reaching into the moved-aside file", () => {
    mkdirSync(join(home, "evidence"));
    const line = (detail: string): string => `${JSON.stringify({ at: "t", kind: "fired", detail })}\n`;
    writeFileSync(previousEvidenceFile("p"), line("a") + line("b"));
    writeFileSync(evidenceFile("p"), line("c"));
    expect(readEvidenceTail("p", line("b").length + line("c").length + 3).map((e) => e.detail)).toEqual(["b", "c"]);
    expect(readEvidenceTail("p", line("c").length).map((e) => e.detail)).toEqual(["c"]);
    expect(readEvidenceTail("p", 1 << 20).map((e) => e.detail)).toEqual(["a", "b", "c"]);
    expect(readEvidenceTail("q", 1 << 20)).toEqual([]);
    expect(existsSync(evidenceFile("q"))).toBe(false);
  });

  it("keeps a large input receipt out of the evidence tail and reads it by run", () => {
    const files = Array.from({ length: 8_000 }, (_, index) => ({
      path: `plugins/example/source/${index}.ts`,
      source: "commit" as const,
      access: "read" as const,
      outcome: "used" as const,
      sha256: "a".repeat(64),
    }));
    const inputs = [{ pack: "plugin-compliance", rule: "rule", coverage: "partial" as const, files, settings: [], validation: [] }];
    expect(JSON.stringify(inputs).length).toBeGreaterThan(LOOP_TAIL_BYTES);
    appendEvidence("p", { at: "a", kind: "registered", root: "/project" });
    appendEvidence("p", { at: "b", kind: "cost", guardrail: "run", run: "large", inputs });
    const [registration, summary] = readEvidenceTail("p", LOOP_TAIL_BYTES);
    expect(registration?.root).toBe("/project");
    expect(summary).toMatchObject({ run: "large", hasInputEvidence: true });
    expect(summary?.inputs).toBeUndefined();
    expect(withInputEvidence("p", summary!).inputs).toEqual(inputs);
    pad("p");
    appendEvidence("p", { at: "c", kind: "cost", guardrail: "run", run: "newer", inputs });
    expect(withInputEvidence("p", summary!).inputs).toEqual(inputs);
    const newer = readEvidence("p").find(({ run }) => run === "newer")!;
    pad("p");
    appendEvidence("p", { at: "d", kind: "registered", root: "/project" });
    expect(withInputEvidence("p", summary!).inputs).toBeUndefined();
    expect(withInputEvidence("p", newer).inputs).toEqual(inputs);
  });

  it("a moved-aside Evidence file is history of its project, not a project of its own", () => {
    appendEvidence("p", { at: "t", kind: "fired", detail: "one" });
    pad("p");
    appendEvidence("p", { at: "t", kind: "fired", detail: "two" });
    expect(existsSync(previousEvidenceFile("p"))).toBe(true);
    expect(evidenceProjects()).toEqual(["p"]);
  });
});
