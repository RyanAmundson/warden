import { mustGit, reviewGit } from "./gate-runtime.js";

const GENERATED = /^\.warden\/(?:lock\.json|generated\/.+)$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/;
const VERSION_LINE = /^\s*"version": "[^"]+",?$/;
const VERSIONED_TEXT = /\.(?:json|md)$/;
const EDITED = /^:100644 100644 \w+ \w+ M$/;

function versionAt(project, commit) {
  const shown = reviewGit(["show", `${commit}:package.json`], project);
  if (shown.status !== 0) return;
  try {
    return JSON.parse(shown.stdout)?.version;
  } catch {
    return;
  }
}

function changedFiles(project, base, head) {
  const diff = reviewGit(["diff", "--raw", "--no-renames", "--ignore-submodules=none", "-z", base, head, "--"], project);
  if (diff.status !== 0) return;
  const fields = diff.stdout.split("\0").filter(Boolean);
  return fields.flatMap((entry, i) => i % 2 === 0 ? [{ entry, file: fields[i + 1] }] : []);
}

function onlyVersionMoved({ project, base, head, from, to }, { entry, file }) {
  if (!EDITED.test(entry) || !VERSIONED_TEXT.test(file)) return false;
  const [before, after] = [base, head].map((commit) => mustGit(["show", `${commit}:${file}`], project).split("\n"));
  return before.length === after.length && after.every((line, i) => line === before[i] ||
    line === before[i].replaceAll(from, to) && (file.endsWith(".md") || VERSION_LINE.test(line)));
}

function versionMove(project, base, head, edited) {
  const [from, to] = [base, head].map((commit) => versionAt(project, commit));
  if (from === to || !VERSION.test(from) || !VERSION.test(to)) return;
  if (edited.every((change) => onlyVersionMoved({ project, base, head, from, to }, change))) return `This commit only moves the version from ${from} to ${to}.`;
}

export function releaseOnly(project, base, head) {
  if (!base || base === head) return;
  const changes = changedFiles(project, base, head);
  if (changes === undefined) return;
  if (changes.length === 0) return "This commit changes no files that this check covers.";
  const edited = changes.filter(({ file }) => !GENERATED.test(file));
  return edited.length === 0 ? "This commit only updates files that Warden generates." : versionMove(project, base, head, edited);
}
