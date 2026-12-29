import { type Observable, animationFrames, map, pairwise } from "rxjs";

export const frameSeconds = (): Observable<number> => animationFrames().pipe(
  pairwise(),
  map(([before, now]) => (now.elapsed - before.elapsed) / 1000),
);
