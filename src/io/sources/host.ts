import { tmpdir } from "node:os";
import { defer, of, type Observable } from "rxjs";

export const hostEnvironment = (): Observable<{ temp: string; env: NodeJS.ProcessEnv }> => defer(() => of({ temp: tmpdir(), env: { ...process.env } }));
