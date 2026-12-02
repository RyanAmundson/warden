import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASELINE_PATH, readBaseline, writeBaseline } from "../../dist/src/runner/baseline.js";
import { applyCase, inputs, startingBaseline } from "./baseline-case.mjs";

export default {
  inputs,
  setup() {
    const root = mkdtempSync(join(tmpdir(), "warden-baseline-replay-"));
    mkdirSync(join(root, ".warden"));
    return root;
  },
  run(root, input, step) {
    const baseline = existsSync(join(root, BASELINE_PATH)) ? readBaseline(root) : startingBaseline(input.allowance);
    const { next } = applyCase(input, baseline);
    writeBaseline(root, next);
    step();
  },
  snapshot: readBaseline,
  teardown: (root) => rmSync(root, { recursive: true, force: true }),
};
