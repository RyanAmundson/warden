import { wallTime } from "../runner/sources/clock.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileText } from "../io/sources/file-contents.js";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../compiler/lock.js";
import { linkRecord, wardenHome } from "../runner/evidence.js";
import type { ReviewSeries } from "./series.js";

type Scope = Pick<ReviewSeries, "repository"> & Partial<Omit<ReviewSeries, "repository">>;

interface Proposal {
  action: string;
  practice: string;
  evidence: readonly unknown[];
}

interface Content {
  scope: Scope;
  proposal: Proposal;
}

const exists = (cause: unknown): boolean => typeof cause === "object" && cause !== null && "code" in cause && cause.code === "EEXIST";

export function recordProposals(scope: Scope, proposals: Proposal[]) {
  return proposals.map((proposal) => {
    const content: Content = JSON.parse(JSON.stringify({ scope, proposal }));
    const id = sha256(canonicalJson(content));
    const path = join(wardenHome(), "review", "proposals", sha256(scope.repository), `${id}.json`);
    const record = { schema: 1, id, recordedAt: new Date(readSnapshot(wallTime())).toISOString(), ...content };
    try {
      linkRecord(path, record);
      return record;
    } catch (cause) {
      if (!exists(cause)) throw cause;
      try {
        const existing: typeof record = JSON.parse(readSnapshot(fileText(path, "utf8")));
        const { schema, id: saved, recordedAt, ...payload } = existing;
        if (schema === 1 && saved === id && Number.isFinite(Date.parse(recordedAt)) &&
            canonicalJson(payload) === canonicalJson(content)) return existing;
      } catch (error) {
        throw new Error(`Invalid proposal record at ${path}. Restore it from backup before recording proposals again.`, { cause: error });
      }
      throw new Error(`Invalid proposal record at ${path}. Restore it from backup before recording proposals again.`);
    }
  });
}
