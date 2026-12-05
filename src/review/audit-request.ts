import { sha256 } from "../compiler/lock.js";
import { availableRoutes } from "../glossary/routes.js";
import { isFields } from "../records/load.js";
import { structuredReview } from "./structured.js";
import { monotonicTime } from "../runner/sources/clock.js";
import { snapshot } from "../io/bridges/snapshot.js";
import { superpowersReview } from "./superpowers.js";

const schema = JSON.stringify({
  type: "object", additionalProperties: false, required: ["report", "requirementsAssessment", "responsibilityAssessment"],
  properties: { report: { type: "string" }, requirementsAssessment: { type: "string" }, responsibilityAssessment: { type: "string" } },
});

function readAssessment(response: unknown) {
  if (!isFields(response)) throw new Error("Missing reviewer response.");
  const { report, requirementsAssessment, responsibilityAssessment } = response;
  if (![report, requirementsAssessment, responsibilityAssessment].every(text => typeof text === "string" && text.trim()) || typeof report !== "string") throw new Error("The reviewer did not return both assessments and its report.");
  return { report, requirementsAssessment, responsibilityAssessment };
}

export async function requestAssessment(request: { instructions: string; payload: string }, scope: Parameters<typeof superpowersReview.normalize>[1]) {
  const { instructions, payload } = request;
  const prompt = instructions + "\n" + payload;
  const input = sha256(prompt);
  const bytes = Buffer.byteLength(prompt);
  if (bytes > 384 * 1024) return { status: "error", detail: JSON.stringify({ input, bytes, attempts: [], error: "Warden could not review the full comparison because its input exceeds 384 KiB." }) };
  const deadline = snapshot(monotonicTime()) + 90000;
  const attempts: { reviewer: string; provider: string; reason: string }[] = [];
  for (const route of await availableRoutes()) {
    const remaining = Math.floor(deadline - snapshot(monotonicTime()));
    if (remaining <= 0) break;
    const reviewer = route.account ?? route.command ?? route.provider;
    try {
      const response = readAssessment(await structuredReview(route, { ...request, schema }, remaining));
      const result = superpowersReview.normalize(response.report, scope);
      const incomplete = result.findings.find(f => f.severity === "environment");
      const status = incomplete ? "error" : result.verdict === "pass" && !result.findings.length ? "pass" : "fail";
      return { status, detail: JSON.stringify({ reviewer, provider: route.provider, input, attempts, ...response, findings: result.findings }) };
    } catch (error) {
      attempts.push({ reviewer, provider: route.provider, reason: String(error) });
    }
  }
  return { status: "error", detail: JSON.stringify({ input, attempts, error: "No reviewer completed this comparison." }) };
}
