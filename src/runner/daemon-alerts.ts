import { RELEASES } from "../compiler/emit.js";
import { FIRST_STAMPING, LOCK_PATH, olderThan } from "../compiler/lock.js";
import { COMMIT_LOOKUP_BATCH, type Committed, commitsOf, commonDir, lockVersionAt } from "./changed.js";
import { type AuditOnlyProject, type Detection, HISTORY, type Index, emptyIndex, readState, refresh, stamped } from "./daemon-state.js";
import { LOOP_TAIL_BYTES, evidenceProjects, readEvidenceTail } from "./evidence.js";

const REPO_WIDE = new Set(["hook-unwired", "unchecked-commit", "untrusted-trust"]);

export const UNWIRED = new Set(["hook-unwired", "hooks-disabled", "plugin-missing", "plugin-disabled", "gate-off", "removed"]);

const repoWide = (d: Detection): boolean => REPO_WIDE.has(d.detail) || (d.detail === "scan-error" && d.file === HISTORY);

export async function openAlerts(root: string, audit = false): Promise<Detection[]> {
  const repo = commonDir(root);
  const indexes = new Map<string, Index>();
  const indexOf = (project: string): Index => {
    const known = indexes.get(project);
    if (known !== undefined) return known;
    const fresh = refresh(emptyIndex(), project);
    indexes.set(project, fresh);
    return fresh;
  };
  const alerts = Object.values((await readState()).roots)
    .flatMap((r) => r.open)
    .filter((d) => d.repo === repo && (d.root === root || repoWide(d)));
  if (audit) return alerts.filter((d) => !REPO_WIDE.has(d.detail));
  const unchecked = [...new Set(alerts.filter((d) => d.detail === "unchecked-commit").map((d) => d.file))];
  const commits = new Map<string, Committed>();
  for (let offset = 0; offset < unchecked.length; offset += COMMIT_LOOKUP_BATCH) {
    for (const commit of commitsOf(root, unchecked.slice(offset, offset + COMMIT_LOOKUP_BATCH))) commits.set(commit.commit, commit);
  }
  return alerts.filter((d) => {
    const commit = d.detail === "unchecked-commit" ? commits.get(d.file) : undefined;
    return commit === undefined || !stamped(root, indexOf(d.project), commit);
  });
}

export const discoverRoots = (auditOnly: ReadonlyMap<string, AuditOnlyProject>): string[] => {
  const roots = evidenceProjects().filter((project) => !auditOnly.has(project))
    .flatMap((p) => readEvidenceTail(p, LOOP_TAIL_BYTES).flatMap((e) => (e.root === undefined ? [] : [e.root])));
  return [...new Set(roots)];
};

export type Found = Omit<Detection, "project" | "root" | "repo">;

const stampingVersion = (root: string, c: Committed, running: unknown): string | undefined => {
  const version = lockVersionAt(root, c.commit);
  if (version === undefined || !/^\d+\.\d+\.\d+$/.test(version) || olderThan(version, FIRST_STAMPING)) return undefined;
  if (typeof running !== "string") throw new Error(`${c.commit} is stamped by Warden ${version}, but this daemon's package.json names ${JSON.stringify(running)} as its own version, which cannot be compared. Next action: install Warden again`);
  return olderThan(running, version) ? undefined : version;
};

export const trustAction = (root: string, commit: string): string => `ask the repository owner to run warden trust ${commit} --key <their trust key> --reason "<why>" in ${root}, in a terminal, and enter the key's passphrase; an agent cannot do this step`;

const unstampable = (root: string, c: Committed, running: unknown): string =>
  `fix any findings in a new commit, and to close this alert ${trustAction(root, c.commit)}, because its ${LOCK_PATH} is missing, unreadable, older than Warden ${FIRST_STAMPING}, or newer than this daemon's Warden ${running}, so no release can stamp it`;

export const uncheckedAlert = (root: string, c: Committed, base: string, running: unknown): Found => {
  const short = c.commit.slice(0, 12);
  const version = stampingVersion(root, c, running);
  if (version === undefined) return { file: c.commit, detail: "unchecked-commit", next: unstampable(root, c, running) };
  const warden = version === running ? "warden" : `npx --yes --package=${RELEASES}#v${version} warden`;
  const verify =
    c.parents[0] === undefined
      ? `run git switch -c warden-check-${short} ${base}, then git read-tree -u --reset ${short}, then ${warden} check --base ${base}`
      : `in a checkout of commit ${short} with nothing staged, run ${warden} check --base ${short}^`;
  const recover = `If the check finds a Guardrail violation, fix it in a new commit. Warden never blocks work, so this alert only reports`;
  return { file: c.commit, detail: "unchecked-commit", next: `${verify}. ${recover}` };
};
