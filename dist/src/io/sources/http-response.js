import { defer } from "rxjs";
export const httpResponse = (url, options) => defer(() => fetch(url, options));
