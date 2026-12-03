import { createServer } from "node:http";
import { defer, of } from "rxjs";
export const requestServer = (listener) => defer(() => of(createServer(listener)));
