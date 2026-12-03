import { firstValueFrom } from "rxjs";
import { commandReply } from "../io/sources/command-reply.js";
import { isFields } from "../records/load.js";
import { onPath } from "../runner/needs.js";

export interface Route {
  provider: string;
  account?: string;
  command?: string;
}

export async function availableRoutes(): Promise<Route[]> {
  const command = process.env.WARDEN_REVIEW_RUNNER;
  if (command) return [{ provider: "custom", command }];
  if (!onPath("agent-pool")) return ["codex", "claude"].filter(onPath).map(provider => ({ provider }));
  const { stdout } = await firstValueFrom(commandReply("agent-pool", ["status", "--json"], { timeout: 30000 }));
  const report: unknown = JSON.parse(stdout);
  if (!isFields(report) || !isFields(report.routing) || !Array.isArray(report.routing.routes)) throw new Error("Agent pool returned no routing inventory.");
  const rows = report.routing.routes.filter(isFields).filter(r => typeof r.account === "string" &&
    (r.provider === "claude" || r.provider === "codex" || r.provider === "zai"));
  rows.sort((a, b) => Number(typeof b.pressure === "number") - Number(typeof a.pressure === "number"));
  return rows.flatMap(r => typeof r.provider === "string" && typeof r.account === "string" ? [{ provider: r.provider, account: r.account }] : []);
}
