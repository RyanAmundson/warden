import { animationFrames, map, pairwise } from "rxjs";
export const frameSeconds = () => animationFrames().pipe(pairwise(), map(([before, now]) => (now.elapsed - before.elapsed) / 1000));
