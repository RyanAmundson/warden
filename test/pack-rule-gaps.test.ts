import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";
import { loadRecords } from "../src/records/load.js";
import { adapters, prefixOf, runGuardrails } from "../src/runner/run.js";

const wardenRoot = resolve(import.meta.dirname, "..");

const settings: Record<string, string> = {
  architecture: '{ groupCollections: [{ collection: "[services]", suffix: "-service" }] }',
  "plugin-compliance": "{ plugins: [plugin] }",
};

const status = async (pack: string, id: string, files: Record<string, string>): Promise<string | undefined> => {
  const root = await mkdtemp(join(tmpdir(), "warden-gaps-"));
  try {
    const write = async (file: string, content: string): Promise<void> => {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), content);
    };
    await write("tsconfig.json", '{ "compilerOptions": { "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler", "noEmit": true }, "include": ["src"] }');
    const paths = pack === "signals" || pack === "rxjs-declarative" ? "src/**" : "**/*";
    await write(".warden/config.yaml", `warden: 0.1.0\nproject: sample\nbase: main\npacks:\n  - id: ${pack}\n    paths: ["${paths}"]\n${settings[pack] === undefined ? "" : `    settings: ${settings[pack]}\n`}tierBudgetMs: { edit: 1000, commit: 2000, boundary: 5000 }\nloopBreakerRepeats: 3\n`);
    for (const [file, content] of Object.entries(files)) await write(file, content);
    const set = await loadRecords(root, wardenRoot);
    const g = set.packs.find((p) => p.id === pack)?.practices.flatMap((p) => p.guardrails).find((x) => x.id === id);
    if (g === undefined) throw new Error(`no Guardrail ${id}`);
    for (const [path, content] of Object.entries(adapters.get(prefixOf(g))?.emit([g], set) ?? {})) await write(path, content);
    const results = await runGuardrails(set, [g], Object.keys(files), { root, generatedDir: join(root, ".warden/generated") });
    return results.find((r) => r.guardrail === id)?.status;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const ts = (text: string): Record<string, string> => ({ "src/a.ts": `${text}\n` });
const plugin = (text: string): Record<string, string> => ({ "plugin/plugin.ts": "export const p = definePlugin({});\n", "plugin/main.ts": `${text}\n` });
const declared = (text: string): Record<string, string> => ({ "plugin/plugin.ts": `${text}\n` });
const manifest = 'const definePlugin = <T,>(d: T): T => d;\nexport const p = definePlugin({ manifest: { id: "p", name: "P", version: "1.0.0", features: [] }, main: () => import("./main.js") });\n';
const peer = (id: string): Record<string, string> => ({ "plugin/plugin.ts": manifest, "plugin/main.ts": `export const go = (registry: { request(id: string): unknown }) => registry.request("${id}");\n`, "plugin/CONTRACT.md": "other.svc@1 and other.svc\n" });

const cases: [pack: string, id: string, want: "fail" | "pass" | "not-applicable", files: Record<string, string>][] = [
  ["declarative-ui", "declarative-ui-subscribe-in-effect", "fail", ts("React.useEffect(() => { const s = a$.subscribe(f); return () => s.unsubscribe(); }, []);")],
  ["declarative-ui", "declarative-ui-set-in-effect", "fail", ts("React.useEffect(() => { setA(1); }, []);")],
  ["declarative-ui", "declarative-ui-set-in-effect", "fail", ts("const [a, dispatch] = useReducer(r, 0); useEffect(() => { dispatch(1); }, []);")],
  ["declarative-ui", "declarative-ui-set-in-effect", "fail", ts("const [a, update] = React.useState(0); useEffect(() => update(1), []);")],
  ["declarative-ui", "declarative-ui-set-in-effect", "pass", ts("const [a, update] = useState(0); useEffect(() => { const s = on(() => update(1)); return s; }, []);")],
  ["declarative-ui", "declarative-ui-set-in-effect", "pass", ts("const [a, update] = load(); useEffect(() => { update(1); }, []);")],
  ["declarative-ui", "declarative-ui-no-dom-writes", "fail", ts('el.className = "x";')],
  ["declarative-ui", "declarative-ui-no-dom-writes", "fail", ts('el.insertAdjacentHTML("beforeend", "x");')],
  ["declarative-ui", "declarative-ui-no-dom-queries", "fail", ts('window.document.querySelector("x");')],
  ["declarative-ui", "declarative-ui-no-dom-writes", "fail", ts('el.setAttribute("class", "x");')],
  ["declarative-ui", "declarative-ui-no-dom-writes", "pass", ts('el.setAttribute("href", "x"); const c = el.className;')],
  ["rxjs-declarative", "rxjs-no-signal-imports", "fail", ts('import * as ng from "@angular/core"; export const a = ng.signal(0);')],
  ["rxjs-declarative", "rxjs-no-signal-imports", "pass", ts('import * as ng from "@angular/core"; export const a = ng.inject(0);')],
  ["rxjs-declarative", "rxjs-no-exposed-subjects", "fail", ts('import { Subject } from "rxjs"; const s = new Subject(); export { s };')],
  ["rxjs-declarative", "rxjs-no-exposed-subjects", "fail", ts('import { Subject } from "rxjs"; const s = new Subject(); export default s;')],
  ["rxjs-declarative", "rxjs-no-exposed-subjects", "fail", ts('import { Subject as S } from "rxjs"; export const s = new S();')],
  ["rxjs-declarative", "rxjs-no-exposed-subjects", "fail", ts("export class A { #s = new Subject(); get s() { return this.#s; } }")],
  ["rxjs-declarative", "rxjs-no-exposed-subjects", "fail", ts("export class A { s = new Subject(); }")],
  ["rxjs-declarative", "rxjs-no-exposed-subjects", "pass", ts("export class A { #s = new Subject(); get s() { return this.#s.asObservable(); } private t() { return this.#s; } }")],
  ["rxjs-declarative", "rxjs-no-exposed-subjects", "pass", ts('import { Subject } from "rxjs"; const s = new Subject(); const o = s.asObservable(); export { o };')],
  ["rxjs-declarative", "rxjs-relay", "fail", ts('import { of, Subject } from "rxjs"; const out = new Subject(); export const s = of(1).subscribe(out);')],
  ["rxjs-declarative", "rxjs-relay", "pass", ts('import { of } from "rxjs"; const out = { next() {} }; export const s = of(1).subscribe(out);')],
  ["signals", "signals-no-subjects", "fail", ts('import { Subject } from "rxjs/internal/Subject"; export const a = new Subject();')],
  ["signals", "signals-no-subjects", "fail", ts('export const a = async () => new (await import("rxjs")).Subject();')],
  ["signals", "signals-no-subjects", "fail", ts('export const a = async () => { const { Subject } = await import("rxjs"); return new Subject(); };')],
  ["signals", "signals-no-subjects", "fail", ts('import * as rx from "rxjs"; export const a = new rx.BehaviorSubject(0);')],
  ["signals", "signals-no-subjects", "pass", ts('import * as rx from "rxjs"; export const a = rx.of(0);')],
  ["signals", "signals-no-subjects", "pass", ts('import type { Subject } from "rxjs"; export type A = Subject<number>;')],
  ["signals", "signals-no-subjects", "pass", ts('import { type Subject, of } from "rxjs"; export const a = of(1) as Subject<number>;')],
  ["signals", "signals-no-subjects", "fail", ts('export * from "rxjs";')],
  ["signals", "signals-no-subjects", "fail", ts('import * as rx from "rxjs"; export const a = new rx[`Subject`]();')],
  ["signals", "signals-no-subjects", "pass", ts('export * from "rxjs/operators";')],
  ["signals", "signals-no-subjects", "pass", ts('const Subject = "of"; export const a = async () => { const { [Subject]: x } = await import("rxjs"); return x; };')],
  ["principles", "principles-unused-exports", "fail", { ...ts("export const x = 1;\nexport const y = 2;"), "src/b.ts": 'import * as a from "./a";\nconsole.log(a.x, (a: number) => a);\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export default 2;"), "src/b.ts": 'import * as a from "./a";\nconsole.log(a["default"]);\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export default 2;"), "src/b.ts": 'import * as a from "./a";\nconsole.log(a . default, "x");\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const x = 1;"), "src/b.ts": 'import * as a from "./a";\nconsole.log(a["x"]);\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const x = 1;"), "src/b.ts": 'import * as a from "./a";\nexport class C { [a.x](a: number): number { return a; } }\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const x = 1;"), "src/b.ts": 'import * as a from "./a";\nexport { a };\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const x = 1;"), "src/b.ts": 'import * as a from "./a";\nexport const c = { a };\n' }],
  ["principles", "principles-unused-exports", "fail", { ...ts("export const x = 1;\nexport const y = 1;"), "src/b.ts": 'import * as a from "./a";\nconst { a: c } = { a: a.x };\nexport class D { a = c; }\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const x = 1;"), "src/b.ts": 'import { x } from "./a";\nimport y = require(x);\nconsole.log(y);\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export interface X { n: number }"), "src/b.ts": 'import * as a from "./a";\nexport function f(a: a.X): number { return a.n; }\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const dec = 1;"), "src/b.ts": 'import * as a from "./a";\nexport class C { @a.dec() m(a: number): number { return a; } }\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export interface X { n: number }"), "src/b.ts": 'import * as a from "./a";\nexport function f(a: number) { const x: a.X = { n: a }; return x; }\n' }],
  ["principles", "principles-unused-exports", "fail", { ...ts("export const x = 1;\nexport const y = 1;"), "src/b.ts": 'import * as a from "./a";\nconsole.log(a.x);\nexport const f = (): number => { const a = 1; return a; };\n' }],
  ["principles", "principles-unused-exports", "fail", { ...ts("export const x = 1;\nexport const y = 1;"), "src/b.ts": 'import * as a from "./a";\nconsole.log(a.x);\nexport const f = (o: number[]): void => { for (const a of o) console.log(a); try { f(o); } catch (a) { console.log(a); } };\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export type X = 1;"), "src/b.ts": 'import * as a from "./a";\n/** @type {a.X} */\nexport const c = 1;\n' }],
  ["principles", "principles-unused-exports", "fail", { ...ts("export const x = 1;\nexport default 2;"), "src/b.ts": 'import * as a from "./a";\nconsole.log(a.x, "a.default");\n' }],
  ["signals", "signals-no-subjects", "fail", ts('export const a = import("rxjs").then((rx) => new rx.Subject());')],
  ["signals", "signals-no-subjects", "fail", ts('export const a = import("rxjs").then(({ Subject }) => new Subject());')],
  ["signals", "signals-no-subjects", "pass", ts('import * as rx from "rxjs"; const x = { Subject: 1 }; export const a = [x.Subject, rx.of(1)];')],
  ["rxjs-declarative", "rxjs-no-signal-imports", "pass", ts('import * as ng from "@angular/core"; const c = new AbortController(); export const a = [c.signal, ng.inject(0)];')],
  ["declarative-ui", "declarative-ui-no-dom-writes", "pass", ts('const config = { className: "" }; config.className = "x";')],
  ["principles", "principles-unused-private-typescript", "fail", ts("export class A { private x = 1; f(): number { const x = 2; return x; } }")],
  ["principles", "principles-unused-private-typescript", "pass", ts("export class A { b: number; constructor(private x: number) { this.b = x; } }")],
  ["principles", "principles-unused-exports", "fail", { ...ts("export const x = 1;\nexport default 2;"), "src/b.ts": 'import * as a from "./a";\nconsole.log(a.x);\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const x = 1;\nexport default 2;"), "src/b.ts": 'import * as a from "./a";\nconsole.log(a.x, a.default);\n' }],
  ["typescript", "typescript-no-assertion", "pass", ts("export const a = <const>[1];")],
  ["typescript", "typescript-no-assertion", "fail", ts("export const a = <number>v;")],
  ["typescript", "typescript-strict-null", "fail", ts("export const a: string = undefined;")],
  ["typescript", "typescript-strict-null", "fail", ts("export const a = (xs: string[]): string => xs.find((x) => x);")],
  ["typescript", "typescript-strict-null", "fail", ts("const f = (s: string): number => s.length; export const a = f(undefined);")],
  ["typescript", "typescript-strict-null", "fail", ts("export const a: { b: string } = { b: null };")],
  ["typescript", "typescript-strict-null", "pass", ts('export const a: number = "x";')],
  ["typescript", "typescript-strict-null", "pass", ts('export const a = (v: string | undefined): boolean => v !== undefined;\nexport const b: number = "undefined";')],
  ["typescript", "typescript-no-implicit-any", "fail", ts("export const a = (...xs) => xs;")],
  ["typescript", "typescript-no-implicit-any", "fail", ts('export const a = (o: { b: number }, k: string) => o[k];')],
  ["typescript", "typescript-no-implicit-any", "pass", ts("export const a = (...xs: number[]) => xs;")],
  ["principles", "principles-unused-private-typescript", "fail", ts("export class A { private a = 1; }")],
  ["principles", "principles-unused-private-typescript", "fail", ts("export class A { private a = 1; set(): void { this.a = 2; } }")],
  ["principles", "principles-unused-private-typescript", "fail", ts("export class A { constructor(private a: number) {} }")],
  ["principles", "principles-unused-private-typescript", "fail", ts("export class A { private go(): void {} }")],
  ["principles", "principles-unused-private-typescript", "pass", ts("export class A { private a = 1; get(): number { return this.a; } }")],
  ["principles", "principles-unused-private-typescript", "pass", ts("export class A { private a = 1; get(): number { const { a } = this; return a; } }")],
  ["principles", "principles-unused-private-typescript", "pass", ts('export class A { private a = 1; get(): number { return this["a"]; } }')],
  ["principles", "principles-unused-private-typescript", "pass", ts("export class A { private static only = new A(); private constructor() {} static get(): A { return A.only; } }")],
  ["principles", "principles-unused-exports", "fail", { ...ts("export const x = 1;\nexport default 2;"), "src/b.ts": 'import { x } from "./a";\nconsole.log(x);\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const x = 1;\nexport default 2;"), "src/b.ts": 'import y, { x } from "./a";\nconsole.log(x, y);\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export default 2;"), "src/b.ts": 'export { default as y } from "./a";\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const x = 1;\nexport default 2;"), "src/b.ts": 'import { x } from "./a";\nexport const y = [x, import("./a")];\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const loader = 1;\nexport default 2;"), "src/b.ts": 'import { loader } from "./a";\nconsole.log(loader);\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const x = 1;\nexport const y = 2;"), "src/b.ts": 'import * as a from "./a";\nconsole.log(a);\n' }],
  ["principles", "principles-unused-exports", "fail", { ...ts("export const x = 1;\nexport const y = 2;"), "src/b.ts": 'import * as a from "./a";\nconsole.log(a.x);\n' }],
  ["principles", "principles-unused-exports", "fail", { ...ts("export const x = 1;\nexport const y = 1;"), "src/b.ts": 'import * as a from "./a";\nexport const { x: z } = a;\n' }],
  ["principles", "principles-unused-exports", "fail", { ...ts("export const x = 1;\nexport const y = 1;"), "src/b.ts": 'import * as a from "./a";\nlet x: number;\n({ x } = a);\nexport const { "x": w } = (a);\nconsole.log(x);\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const x = 1;\nexport const y = 1;"), "src/b.ts": 'import * as a from "./a";\nexport const { x, ...rest } = a;\nconsole.log((a).x);\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const x = 1;\nexport default 2;"), "src/b.ts": 'import * as a from "./a";\nexport class C { set a(v: number) {} }\nconsole.log(a);\n' }],
  ["principles", "principles-unused-exports", "pass", { ...ts("export const x = 1;"), "src/b.ts": 'import * as a from "./a";\nconsole.log((a).x);\n' }],
  ["principles", "principles-unused-private-typescript", "pass", ts("export class A { n = 0; private set x(v: number) { this.n = v; } f(): void { this.x = 1; } }")],
  ["principles", "principles-single-implementation", "fail", { ...ts("export interface A { x: number }"), "src/b.ts": 'import type { A as Z } from "./a";\nexport class B implements Z { x = 1; }\n' }],
  ["principles", "principles-single-implementation", "pass", { ...ts("export interface A { x: number }"), "src/b.ts": 'import type { A as Z } from "./a";\nexport class B implements Z { x = 1; }\nexport const c: Z = { x: 2 };\n' }],
  ["collection-folders", "warden-collection-plural", "fail", { "src/[process]/a/index.ts": "1;\n" }],
  ["collection-folders", "warden-collection-plural", "pass", { "src/[children]/a/index.ts": "1;\n", "src/[board-people]/a/index.ts": "1;\n", "src/[processes]/a/index.ts": "1;\n" }],
  ["declarative-ui", "declarative-ui-subscribe-in-effect", "not-applicable", ts('export const description = "useEffect()";')],
  ["declarative-ui", "declarative-ui-set-in-effect", "not-applicable", ts('export const description = "useLayoutEffect()";')],
  ["principles", "principles-unused-private-members", "not-applicable", ts("export class Example { private value = 1; }")],
  ["collection-folders", "warden-collection-items-share-one-shape", "not-applicable", { "src/[widgets]/a/index.ts": "1;\n", "src/[widgets]/b/main.ts": "1;\n" }],
  ["collection-folders", "warden-collection-items-share-one-shape", "fail", { "src/[widgets]/a/index.ts": "1;\n", "src/[widgets]/b/index.ts": "1;\n", "src/[widgets]/c/main.ts": "1;\n" }],
  ["architecture", "architecture-implements-port", "pass", { "src/[services]/git-service/create.ts": 'import type { CreateGitService } from "./git-service";\nexport const create = (() => 1) satisfies CreateGitService;\n' }],
  ["architecture", "architecture-implements-port", "fail", { "src/[services]/git-service/create.ts": 'import type { Other } from "./other";\nexport const create = (() => 1) satisfies Other;\n' }],
  ["architecture", "architecture-adapter-isolation", "fail", { "src/[services]/git-service/adapters/lib/a.ts": 'import { p } from "../../../run-service/adapters/cli/p";\nexport const a = p;\n' }],
  ["architecture", "architecture-adapter-isolation", "fail", { "src/[services]/git-service/adapters/lib/a.ts": 'import { p } from "../cli";\nexport const a = p;\n' }],
  ["architecture", "architecture-adapter-isolation", "pass", { "src/[services]/git-service/adapters/lib/a.ts": 'import { p } from "./deep/p";\nimport { q } from "../../q";\nexport const a = [p, q];\n' }],
  ["plugin-compliance", "warden-pq-sdk-1", "fail", declared("// definePlugin({})\nexport const plugin = {};")],
  ["plugin-compliance", "warden-pq-sdk-1", "fail", declared("export const a = definePlugin({});\nexport const b = definePlugin({});")],
  ["plugin-compliance", "warden-pq-sdk-1", "pass", declared('import { definePlugin as define } from "@sdk/core";\nexport const plugin = define({});')],
  ["plugin-compliance", "warden-pq-sdk-1", "pass", declared('import * as sdk from "@sdk/core";\nexport const plugin = sdk.definePlugin<number>({});')],
  ["plugin-compliance", "warden-pq-world-1", "pass", plugin("export const a = (fetch: () => number) => fetch();")],
  ["plugin-compliance", "warden-pq-world-1", "pass", plugin("export const a = (o: { fetch: () => number }) => { const { fetch } = o; return fetch() + o.fetch(); };")],
  ["plugin-compliance", "warden-pq-world-1", "fail", plugin("export const a = (o: { fetch: () => number }) => fetch(o);")],
  ["plugin-compliance", "warden-pq-world-1", "fail", plugin("export const a = { fetch };")],
  ["plugin-compliance", "warden-pq-world-2", "fail", plugin("export const a = (): void => { setTimeout(a, 1000); };")],
  ["plugin-compliance", "warden-pq-world-2", "fail", plugin("export function tick(): void { window.setTimeout(() => { tick(); }, 1000); }")],
  ["plugin-compliance", "warden-pq-world-2", "fail", plugin("export class A { tick(): void { setTimeout(() => this.tick(), 1000); } }")],
  ["plugin-compliance", "warden-pq-world-2", "pass", plugin("export const a = (b: () => void): void => { setTimeout(b, 1000); };")],
  ["plugin-compliance", "warden-pq-world-2", "pass", plugin("export const retry = (n: number): void => { if (n > 0) setTimeout(() => retry(n - 1), 1000); };")],
  ["plugin-compliance", "warden-pq-world-2", "fail", plugin("export const poll = (n: number): void => { setTimeout(() => poll(n + 1), 1000); };")],
  ["plugin-compliance", "warden-pq-logs-1", "pass", plugin('export const a = [typeof console, typeof globalThis.console, typeof console.log];')],
  ["plugin-compliance", "warden-pq-effects-1", "fail", plugin("export const a = (b: string) => `git merge ${b}`;")],
  ["plugin-compliance", "warden-pq-effects-1", "fail", plugin("export const a = (b: string) => `git -C ${b} commit`;")],
  ["plugin-compliance", "warden-pq-effects-1", "pass", plugin('export const a = (b: string): never => { throw new Error("To stop tracking it, run: " + `git rm --cached ${b} && git add .`); };')],
  ["plugin-compliance", "warden-pq-effects-1", "pass", plugin('export const a = (b: boolean): Error => new TypeError(b ? "git push failed" : "git pull failed");')],
  ["plugin-compliance", "warden-pq-effects-1", "fail", plugin('export const a = (exec: (c: string) => string): never => { throw new Error(exec("git push origin main")); };')],
  ["plugin-compliance", "warden-pq-effects-1", "fail", plugin('export const a = (exec: (c: string) => void, b: string): void => exec("git push " + b);')],
  ["plugin-compliance", "warden-pq-effects-1", "fail", plugin('export const a = (RunError: (c: string) => void): void => RunError("git push");')],
  ["plugin-compliance", "warden-pq-effects-1", "fail", plugin('export const a = (exec: (c: string) => void): void => exec("cd sub && " + "git push");')],
  ["plugin-compliance", "warden-pq-effects-1", "pass", plugin('export const a = (b: boolean): unknown[] => [Error("git commit failed"), new Error(`Stopped: ${b ? "git push failed" : ""}`), new Error("git add failed" as string)];')],
  ["plugin-compliance", "warden-pq-effects-1", "pass", plugin("export const a = (b: string) => `git log ${b}`;")],
  ["plugin-compliance", "warden-pq-logs-1", "fail", plugin("globalThis.console.log(1);")],
  ["plugin-compliance", "warden-pq-logs-1", "fail", plugin("const { log } = console;\nlog(1);")],
  ["plugin-compliance", "warden-pq-logs-1", "fail", plugin('console["log"](1);')],
  ["plugin-compliance", "warden-pq-logs-1", "pass", plugin("export const a = (console: { log(): void }, o: { console: number }) => [console.log(), o.console];")],
  ["plugin-compliance", "warden-pq-interop-3", "fail", peer("other.svc")],
  ["plugin-compliance", "warden-pq-interop-3", "pass", peer("other.svc@1")],
  ["plugin-compliance", "warden-pq-interop-3", "pass", peer("p.svc")],
];

it.each(cases)("%s %s: %s %j", async (pack, id, want, files) => {
  expect(await status(pack, id, files)).toBe(want);
}, 60_000);

it("accepts only executed Vitest assertions as review-gate regression evidence", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "warden-vitest-gate-")));
  const git = (...args: string[]): void => {
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root });
  };
  const put = (file: string, source: string): Promise<void> => writeFile(join(root, file), source);
  const marker = join(root, "later-base-test");
  const run = (test = "node node_modules/vitest/vitest.mjs run --maxWorkers=1") => spawnSync(process.execPath, [join(wardenRoot, "packs/review/gate.js")], {
    cwd: root, encoding: "utf8", env: { ...process.env, WARDEN_FIXTURE_MARKER: marker, WARDEN_BASE: "main",
      WARDEN_SETTINGS: JSON.stringify({ tests: ["*.test.js"], test, vitestResults: true }) },
  });
  const fixture = 'import { it, expect, describe, beforeAll, beforeEach, afterEach, aroundEach, onTestFinished } from "vitest"; import { value } from "./lib.js";\n';
  try {
    git("init", "-q", "-b", "main");
    await put(".gitignore", "node_modules\nlater-base-test\n");
    await put("package.json", '{"type":"module"}');
    await symlink(join(wardenRoot, "node_modules"), join(root, "node_modules"), "dir");
    await put("vitest.config.js", `export default { test: { projects: [
      { test: { name: "witness", include: ["control.test.js"], sequence: { groupOrder: 0 } } },
      { test: { name: "later", include: ["later.test.js"], sequence: { groupOrder: 1 } } }
    ] } };`);
    await put("lib.js", "export const value = 1;");
    const green = 'it("reads the value", () => expect(value).toBeGreaterThan(0));';
    await put("control.test.js", fixture + green);
    await put("later.test.js", fixture + green);
    git("add", ".");
    git("commit", "-qm", "Base");
    await put("lib.js", "export const value = 2;");
    await put("later.test.js", fixture + 'import {writeFileSync} from "node:fs"; it("checks the later file", () => { if (value === 1) writeFileSync(process.env.WARDEN_FIXTURE_MARKER, "ran"); expect(value).toBeGreaterThan(0); });');
    await put("control.test.js", fixture + 'it("checks the changed behavior", () => expect(value).toBe(2));');
    const regression = run();
    expect(regression.status, regression.stdout + regression.stderr).toBe(0);
    expect(existsSync(marker)).toBe(false);

    const lifecycleCases = [
      ...["beforeAll", "beforeEach", "afterEach"].map((hook) => `${hook}(() => { expect(value).toBe(2); }); ${green}`),
      `aroundEach(async (runTest) => { await runTest(); expect(value).toBe(2); }); ${green}`,
      `beforeEach(() => () => expect(value).toBe(2)); ${green}`,
      'it("registers cleanup", () => { onTestFinished(() => expect(value).toBe(2)); });',
      'const extended = it.extend({ data: async ({}, use) => { expect(value).toBe(2); await use(value); } }); extended("uses a fixture", ({ data }) => expect(data).toBeGreaterThan(0));',
    ];
    await put("control.test.js", fixture + lifecycleCases.map((body, index) => `describe("lifecycle ${index}", () => { ${body} });`).join("\n"));
    const setupOnly = run();
    expect(setupOnly.status, setupOnly.stdout + setupOnly.stderr).toBe(2);
    expect(setupOnly.stderr).toContain("executed assertion failure");
    await put("control.test.js", fixture + 'it("fails on the change", async () => expect(await Promise.resolve(value)).toBe(3));');
    const red = run();
    expect(red.status, red.stdout + red.stderr).toBe(1);
    expect(red.stderr).toContain("tests failed on the change");
    await put("feature.js", "export const feature = true;");
    await put("control.test.js", fixture + 'import "./feature.js";\n' + green);
    const missingOnBase = run();
    expect(missingOnBase.status, missingOnBase.stdout + missingOnBase.stderr).toBe(2);
    await put("control.test.js", fixture + 'it.skip("never runs", () => expect(value).toBe(2));');
    const empty = run();
    expect(empty.status, empty.stdout + empty.stderr).toBe(2);
    await put("control.test.js", fixture + green + "\n");
    const hollow = run();
    expect(hollow.status, hollow.stdout + hollow.stderr).toBe(1);
    expect(hollow.stderr).toContain("all pass on the base");
    await put("no-report.cjs", "process.exitCode = 0;");
    const noReport = run("node no-report.cjs");
    expect(noReport.status, noReport.stdout + noReport.stderr).toBe(2);
    await put("bad-report.cjs", 'require("node:fs").writeFileSync(process.env.WARDEN_VITEST_RESULT, "{}");');
    const malformed = run("node bad-report.cjs");
    expect(malformed.status, malformed.stdout + malformed.stderr).toBe(2);
    expect(malformed.stderr).toContain("invalid review report");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
