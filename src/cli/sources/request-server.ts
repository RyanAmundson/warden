import { createServer, type RequestListener, type Server } from "node:http";
import { defer, of, type Observable } from "rxjs";

export const requestServer = (listener: RequestListener): Observable<Server> =>
  defer(() => of(createServer(listener)));
