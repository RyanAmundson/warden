import { columns, cut, padCells, visible } from "./runs.js";
export const runCheckHint = (size) => (size.plain === true ? "run warden check" : "press r to run warden check");
export const clip = (raw, width) => {
    const line = visible(raw);
    return columns(line) > width ? `${cut(line, width - 1)}…` : line;
};
export const spread = (left, right, width) => {
    if (right === "")
        return clip(left, width);
    const room = width - columns(right) - 1;
    if (room < 1)
        return clip(left, width);
    return `${padCells(clip(left, room), room)} ${right}`;
};
export const wrap = (text, width, most) => {
    const lines = [];
    for (const word of text.split(" ")) {
        const last = lines.at(-1);
        if (last !== undefined && last.length + 1 + word.length <= width)
            lines[lines.length - 1] = `${last} ${word}`;
        else
            lines.push(lines.length === 0 ? word : ` ${word}`);
    }
    return lines.slice(0, most).map((line, i, kept) => clip(i === kept.length - 1 && lines.length > most ? `${line}…` : line, width));
};
export const count = (n) => n.toLocaleString("en-US");
export const HEADS = {
    runs: ["q quit  r rerun  l layers  v violations  d determinism", "q quit  r rerun  l layers  v viol  d det"],
    layers: ["q quit  r rerun  l runs  v violations  d determinism", "q quit  r rerun  l runs  v viol  d det"],
    violations: ["q quit  r rerun  v back  d determinism", "q quit  r rerun  v back  d det"],
    determinism: ["q quit  r rerun  d back", "q quit  r rerun  d back"],
};
export const header = (model, [full, short], back, width) => {
    const name = ` WARDEN  ${model.project}`;
    const withBack = (hint) => (back === "" ? hint : `${hint}  ${back}`);
    const rerun = withBack("q quit  r rerun");
    const bare = withBack("q quit");
    const base = `${name} · base ${model.base} · v${model.version}`;
    const version = `${name} · v${model.version}`;
    const tiers = [[base, full], [base, short], [version, full], [version, short], [name, full], [name, short], [version, rerun], [name, rerun], [" WARDEN", rerun], ["", rerun], [" WARDEN", bare], ["", bare]];
    const pick = tiers.find(([left, hint]) => columns(visible(left)) + (left === "" ? 0 : 1) + columns(hint) <= width);
    if (pick === undefined)
        return spread(" WARDEN", bare, width);
    return pick[0] === "" ? pick[1] : spread(pick[0], pick[1], width);
};
