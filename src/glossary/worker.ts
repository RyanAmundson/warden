import { writeAtomic } from "../runner/evidence.js";
import { saveFeedback } from "./feedback.js";
import { reviewWithStandby } from "./readiness.js";
import type { ReviewInput } from "./reviewer.js";

export interface Work {
  input: ReviewInput;
  path: string;
  receipt: { synonyms: { phrase: string; term: string }[]; at: string; session: string; turn: string; harness: string; contextIssue?: string };
}

process.once("message", async ({ input, path, receipt }: Work) => {
  process.disconnect?.();
  const notes = receipt.synonyms.map(s => `Use ${s.term} for ${s.phrase}.`);
  if (receipt.contextIssue) notes.push("Warden could check only the final reply. " + receipt.contextIssue);
  try {
    const { findings, reviewer } = await reviewWithStandby(input);
    writeAtomic(path, JSON.stringify({ ...receipt, status: "reviewed", reviewer, findings }));
    notes.push(...findings.map(f => `${f.kind} (${f.term}): ${f.phrase}. ${f.reason}`));
  } catch (error) {
    writeAtomic(path, JSON.stringify({ ...receipt, status: "review-error", error: String(error) }));
    notes.push(String(error));
  }
  await saveFeedback(path, notes.join("\n"));
});
