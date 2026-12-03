import { defer, type Observable } from "rxjs";

export const httpResponse = (url: string, options: RequestInit): Observable<Response> =>
  defer(() => fetch(url, options));
