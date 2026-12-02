import type { ServerResponse } from "node:http";
import { RecordError } from "../records/load.js";
import { PackSettingsError } from "./pack-settings.js";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly next: string,
  ) {
    super(message);
  }
}

export const sendJson = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "content-type": "application/json" }).end(`${JSON.stringify(body)}\n`);
};

const failure = (cause: unknown): HttpError => {
  if (cause instanceof HttpError) return cause;
  if (cause instanceof PackSettingsError) return new HttpError(cause.status, cause.message, "review the settings in Configuration and try again");
  if (cause instanceof RecordError) {
    return new HttpError(422, cause.message, /Next action: (.*?)\.?$/.exec(cause.message)?.[1] ?? "run warden check in the project and fix what it reports");
  }
  const problem = cause instanceof Error ? cause : new Error(String(cause));
  return new HttpError(500, problem.message, "read the daemon log and fix what it names");
};

export const sendError = (res: ServerResponse, cause: unknown): void => {
  const http = failure(cause);
  sendJson(res, http.status, { error: http.message, next: http.next });
};
