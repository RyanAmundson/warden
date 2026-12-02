import { applyBaseline } from "../../dist/src/runner/baseline.js";

const file = "src/cli/check-verdict.ts";
const rule = "typescript-no-any";

export const inputs = (random) => ({
  allowance: Math.floor(random() * 8),
  untouched: Math.floor(random() * 8),
  touched: Math.floor(random() * 4),
  canRatchet: random() < 0.5,
});

export const startingBaseline = (allowance) => allowance === 0 ? {} : { [rule]: { [file]: allowance } };

export const retained = (baseline) => baseline[rule]?.[file] ?? 0;

export function applyCase(input, baseline) {
  const violations = Array.from({ length: input.untouched + input.touched }, (_, index) => ({
    file, guardrail: rule, line: index + 1, message: "Unexpected any.",
  }));
  const touched = (violation) => violation.line > input.untouched;
  const result = { guardrail: rule, ms: 0, status: violations.length > 0 ? "fail" : "pass", violations };
  const { next, failures } = applyBaseline([result], baseline, [file], {
    existing: () => true, touched, canRatchet: () => input.canRatchet,
  });
  const touchedReported = failures.filter(touched).length;
  return { next, touchedReported, untouchedReported: failures.length - touchedReported };
}
