export const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
export const slope = (points, f) => {
    const xs = points.map(([n]) => Math.log(n));
    const ys = points.map(([, ms]) => Math.log(Math.max(ms - f, 0.001)));
    const mx = mean(xs);
    const my = mean(ys);
    return xs.reduce((n, x, i) => n + (x - mx) * ((ys[i] ?? 0) - my), 0) / xs.reduce((n, x) => n + (x - mx) ** 2, 0);
};
export const slopeByWork = (points, f) => {
    const sizes = points.map(([n, ms]) => ({ n, work: Math.max(ms - f, 0.001) })).map(({ n, work }) => ({ x: Math.log(n - 1), y: Math.log(work), work }));
    const total = sizes.reduce((sum, { work }) => sum + work, 0);
    const mx = sizes.reduce((sum, { x, work }) => sum + work * x, 0) / total;
    const my = sizes.reduce((sum, { y, work }) => sum + work * y, 0) / total;
    return sizes.reduce((sum, { x, y, work }) => sum + work * (x - mx) * (y - my), 0) / sizes.reduce((sum, { x, work }) => sum + work * (x - mx) ** 2, 0);
};
export const scored = (cfg, points, f, k) => ({
    verdict: k > cfg.linearMax ? "superlinear" : k < cfg.sublinearMax ? "sublinear" : "linear",
    k,
    points,
    f,
});
