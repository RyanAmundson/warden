import { applyCase, inputs, retained, startingBaseline } from "./baseline-case.mjs";

export default {
  inputs,
  model: ["lean", "--run", "Baseline.lean"],
  implementation(input) {
    const { next, touchedReported, untouchedReported } = applyCase(input, startingBaseline(input.allowance));
    return { retained: retained(next), touchedReported, untouchedReported };
  },
};
