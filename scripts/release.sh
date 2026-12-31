#!/bin/sh
set -u
if [ "$#" = 2 ] && [ "$1" = --prepare ]; then
  exec node --input-type=module - "$2" <<'NODE'
import { readFileSync, writeFileSync } from "node:fs";
import { compile } from "./dist/src/compiler/compile.js";
const version = process.argv[2];
const read = file => readFileSync(file, "utf8");
const manifests = ["package.json", "package-lock.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"];
const data = manifests.map(file => JSON.parse(read(file)));
const current = data[0].version;
if (!/^\d+\.\d+\.\d+$/.test(version) || version === current) throw Error("Expected a new release version");
if (data.some(m => m.name !== "warden") || data[1].packages[""].name !== "warden") throw Error("Unexpected package or plugin identity");
if (data.some(m => m.version !== current) || data[1].packages[""].version !== current) throw Error("Release manifests disagree");
const test = "test/cli/release.test.ts";
function replaceOnce(path, prefix, suffix) {
  const parts = read(path).split(prefix + current + suffix);
  if (parts.length !== 2) throw Error("Expected one current version pin in " + path);
  return parts.join(prefix + version + suffix);
}
const install = replaceOnce("README.md", "RyanAmundson/warden.git#v", "\n");
const contract = replaceOnce(test, 'const release = "', '";');
data[1].packages[""].version = version;
for (const [index, file] of manifests.entries()) {
  data[index].version = version;
  writeFileSync(file, JSON.stringify(data[index], null, 2) + "\n");
}
writeFileSync("README.md", install);
writeFileSync(test, contract);
const { findings, written } = await compile(process.cwd(), process.cwd());
if (findings.length || !written.includes(".warden/lock.json")) throw Error("Release compile failed " + JSON.stringify(findings));
if (JSON.parse(read(".warden/lock.json")).warden !== version) throw Error("Compiler produced the wrong release");
NODE
fi
if [ $# -ne 1 ] || ! printf '%s\n' "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "usage: npm run release -- <major.minor.patch>" >&2
  exit 2
fi
version=$1
tag=v$version
again="run npm run release -- $version again"
fail() {
  echo "release: $1 Next action: $2." >&2
  exit 2
}
root=$(git rev-parse --show-toplevel) || fail "this is not a git checkout." "run the release from the Warden checkout"
cd "$root" || exit 1
branch=$(git branch --show-current)
[ "$branch" = main ] || fail "the release runs on main, and this checkout is on ${branch:-a detached HEAD}." "run git switch main, then $again"
[ -z "$(git status --porcelain)" ] || fail "the working tree has uncommitted changes." "commit or discard them, then $again"
origin=$(git remote get-url origin) || fail "this checkout has no origin remote." "add the GitHub remote as origin, then $again"
current=$(node -p 'require("./package.json").version') || fail "node cannot read package.json." "install Node.js, then $again"

echo "release: 0/6 admit every bundled pack: its examples and its scaling"
timings=$(mktemp "${TMPDIR:-/tmp}/warden-timings.XXXXXX") || exit 2
admitted=0
WARDEN_TIMING_SUMMARY=$timings npx vitest run --reporter=verbose --project scaling test/bundled-packs.scaling.test.ts || admitted=$?
echo "release: timing warnings from every pack"
if [ -s "$timings" ]; then cat "$timings"; else echo "The pack check stopped before it recorded any."; fi
rm -f "$timings"
[ "$admitted" = 0 ] || fail "a bundled pack failed admission." "fix the rule the test names, then $again"

echo "release: 1/6 prepare the package, release test, and compiled policy together"
paths="package.json package-lock.json .claude-plugin/plugin.json .codex-plugin/plugin.json README.md test/cli/release.test.ts .warden/lock.json .warden/generated"
work=$(mktemp -d "${TMPDIR:-/tmp}/warden-publication.XXXXXX") || exit 2
trap 'rm -rf "$work"' EXIT
base=$(git rev-parse HEAD) || exit 2
if [ "$current" = "$version" ]; then
  base=$(git rev-parse HEAD^) || fail "the release has no parent." "inspect main"
elif git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  fail "tag $tag already exists." "choose an unused version"
fi
expected=$work/expected
mkdir "$expected" || exit 2
prepare_tree() (
  export GIT_INDEX_FILE="$work/index"
  git read-tree "$base" &&
  git checkout-index --all --prefix="$expected/" &&
  ln -s "$root/node_modules" "$expected/node_modules" &&
  (unset GIT_INDEX_FILE && cd "$expected" && sh scripts/release.sh --prepare "$version") &&
  git --work-tree="$expected" add --force -- $paths &&
  git write-tree
)
tree=$(prepare_tree) || fail "could not build the release from $base." "fix preparation, then $again"
if [ "$current" != "$version" ]; then
  [ "$(git rev-parse HEAD)" = "$base" ] && [ -z "$(git status --porcelain)" ] || fail "main changed during admission." "review the new changes before retrying"
  sh scripts/release.sh --prepare "$version" || fail "could not compile the release." "inspect the compiler output and the changed files"
  git add -- $paths || fail "could not stage the release." "inspect git status"
  [ "$(git write-tree)" = "$tree" ] || fail "the staged release differs from fresh preparation." "inspect git diff --cached"
  git commit -q -m "Warden $version" || fail "could not commit the release." "inspect git status"
fi
candidate=$(git rev-parse HEAD) || exit 2
[ "$(git rev-parse HEAD^{tree})" = "$tree" ] || fail "the commit differs from the prepared release." "inspect git diff $base HEAD"
echo "release: 2/6 verify the committed package and regression witness"
node bin/warden.js review verify --base "$base" >"$work/review.json" || fail "review could not run." "inspect the review diagnostics"
node -e 'const r = require(process.argv[1]); if (r.head !== process.argv[2] || r.base !== process.argv[3] || r.outcome !== "passed" || r.checks?.candidate?.outcome !== "passed" || r.checks?.base?.outcome !== "passed" || !r.files.includes("test/cli/release.test.ts")) { console.error(r); process.exitCode = 1; }' "$work/review.json" "$candidate" "$base" || fail "the release lacks passing review evidence." "inspect the test results"
[ "$(git rev-parse HEAD)" = "$candidate" ] && [ -z "$(git status --porcelain)" ] || fail "main changed during review." "inspect git status"
echo "release: 3/6 tag $tag and push the verified commit"
git rev-parse -q --verify "refs/tags/$tag" >/dev/null || git tag "$tag" "$candidate" || fail "git tag $tag failed." "inspect the tag"
[ "$(git rev-parse "refs/tags/$tag^{commit}")" = "$candidate" ] || fail "tag $tag points elsewhere." "inspect the published version"
git push -q --atomic origin "$candidate:refs/heads/main" "refs/tags/$tag" || fail "the push of main and $tag was refused." "fix what git push names, then $again"

echo "release: 4/6 install the global warden from $tag"
npm install -g --loglevel=error --no-audit --no-fund "git+$origin#$tag" || fail "npm install -g of $tag failed." "fix what npm names, then $again"

echo "release: 5/6 pin Warden's pre-commit hook to $tag"
sh scripts/install-hooks.sh "$tag" || fail "install-hooks.sh $tag failed." "fix what it names, then $again"

echo "release: 6/6 confirm warden --version"
installed=$(warden --version) || fail "warden --version failed." "fix what it names, then $again"
[ "$installed" = "$version" ] || fail "warden on PATH is $(command -v warden), which prints $installed." "put $(npm prefix -g)/bin first on PATH, then $again"
echo "release: warden $version is released, installed, and pinned"
