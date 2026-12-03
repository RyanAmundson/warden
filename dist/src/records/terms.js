export function bansIn(prose, term) {
    return term.bans.filter(ban => {
        if (!ban.trim())
            return false;
        const literal = ban.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${literal}(?![\\p{L}\\p{M}\\p{N}_])`, "iu").test(prose);
    });
}
