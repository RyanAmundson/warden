import { fileStatus, readBytes } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { fileStream } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream";
import { type Daemon } from "../runner/daemon-runtime.js";
import { HttpError, sendJson } from "./daemon-http.js";
import { projectsOf } from "./daemon-projects.js";
import { SAFE_NAME, VIDEO_FILE, videosRoot } from "./video.js";

interface Asset {
  file: string;
  type: string;
}

const PAGES = new Set(["/", "/runs", "/run", "/failures", "/configuration", "/projects", "/project", "/about", "/pack-catalog", "/rule-catalog", "/packs", "/rule-strength", "/layers", "/violations", "/determinism", "/tamper"]);

const ASSETS: Record<string, Asset> = {
  "/app.js": { file: "web-dist/app.js", type: "text/javascript; charset=utf-8" },
  "/app.css": { file: "web/app/app.css", type: "text/css; charset=utf-8" },
};

export const assetOf = (pathname: string): Asset | undefined => {
  if (PAGES.has(pathname)) return { file: "web/index.html", type: "text/html; charset=utf-8" };
  return Object.hasOwn(ASSETS, pathname) ? ASSETS[pathname] : undefined;
};

export const sendAsset = (res: ServerResponse, wardenRoot: string, asset: Asset): void => {
  firstValueFrom(readBytes(join(wardenRoot, asset.file))).then(
    (body) => res.writeHead(200, { "content-type": asset.type, "cache-control": "no-cache" }).end(body),
    (cause: Error) => sendJson(res, 500, { error: cause.message, next: "reinstall Warden so its web folder is present" }),
  );
};

const SPLASH: Record<string, string> = { "/splash.mp4": "video/mp4", "/splash-start.webp": "image/webp", "/splash-rest.webp": "image/webp" };

interface VideoFile {
  file: string;
  type: string;
}

const MEDIA: Record<string, string> = { webm: "video/webm", jpg: "image/jpeg" };

const isPresent = (path: string): Promise<boolean> => firstValueFrom(fileStatus(path)).then(() => true, () => false);

const mediaType = (name: string): string => {
  const type = MEDIA[name.slice(name.lastIndexOf(".") + 1)];
  if (type === undefined) throw new HttpError(400, "/api/video needs ?run=<run id>&file=<name>.webm or .jpg", "take run and file from a run's video in GET /api/runs");
  return type;
};

export const videoFile = async (daemon: Daemon, url: URL): Promise<VideoFile> => {
  const project = url.searchParams.get("project");
  const run = url.searchParams.get("run") ?? "";
  const name = url.searchParams.get("file") ?? "";
  if (project === null || !projectsOf(daemon).some((p) => p.project === project)) throw new HttpError(404, `the daemon watches no project named ${project ?? "(none)"}`, "pick a project name from GET /api/projects");
  if (!SAFE_NAME.test(run) || !VIDEO_FILE.test(name)) throw new HttpError(400, "/api/video needs ?run=<run id>&file=<name>.webm or .jpg", "take run and file from a run's video in GET /api/runs");
  const file = join(videosRoot(project), run, name);
  if (!(await isPresent(file))) throw new HttpError(404, `run ${run} of ${project} has no recorded ${name}`, "take run and file from a run's video in GET /api/runs");
  return { file, type: mediaType(name) };
};

export const splashFile = (pathname: string, wardenRoot: string): VideoFile | undefined => {
  const type = Object.hasOwn(SPLASH, pathname) ? SPLASH[pathname] : undefined;
  return type === undefined ? undefined : { file: join(wardenRoot, "web/media", pathname.slice(1)), type };
};

type ByteRange = { kind: "full" } | { kind: "none" } | { kind: "part"; start: number; end: number };

const unacceptable = (range: RegExpExecArray | null, first: string, last: string): boolean =>
  range === null || (first === "" && last === "") || (first !== "" && last !== "" && Number(first) > Number(last));

const bounds = (first: string, last: string, size: number): [number, number] => [
  first === "" ? Math.max(0, size - Number(last)) : Number(first),
  first === "" || last === "" ? size - 1 : Math.min(Number(last), size - 1),
];

const rangeOf = (header: string | undefined, size: number): ByteRange => {
  const range = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  const first = range?.[1] ?? "";
  const last = range?.[2] ?? "";
  if (unacceptable(range, first, last)) return { kind: "full" };
  const [start, end] = bounds(first, last, size);
  return start >= size ? { kind: "none" } : { kind: "part", start, end };
};

export const sendFile = async (req: IncomingMessage, res: ServerResponse, { file, type }: VideoFile): Promise<void> => {
  const size = (await firstValueFrom(fileStatus(file))).size;
  const head = { "content-type": type, "accept-ranges": "bytes", "cache-control": "no-cache" };
  const range = rangeOf(req.headers.range, size);
  if (range.kind === "full") {
    res.writeHead(200, { ...head, "content-length": size });
    pipeline(readSnapshot(fileStream(file)), res, () => {});
    return;
  }
  if (range.kind === "none") {
    res.writeHead(416, { ...head, "content-range": `bytes */${size}` }).end();
    return;
  }
  res.writeHead(206, { ...head, "content-range": `bytes ${range.start}-${range.end}/${size}`, "content-length": range.end - range.start + 1 });
  pipeline(readSnapshot(fileStream(file, { start: range.start, end: range.end })), res, () => {});
};
