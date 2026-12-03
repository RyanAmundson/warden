import type { Term } from "./types.js";

export function bansIn(prose: string, term: Term): string[] {
  return term.bans.filter(ban => {
    if (!ban.trim()) return false;
    const literal = ban.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${literal}(?![\\p{L}\\p{M}\\p{N}_])`, "iu").test(prose);
  });
}
