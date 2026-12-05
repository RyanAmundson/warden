import { tmpdir } from "node:os";
import { defer, of } from "rxjs";
export const hostEnvironment = () => defer(() => of({ temp: tmpdir(), env: { ...process.env } }));
