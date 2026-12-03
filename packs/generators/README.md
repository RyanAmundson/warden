# Generated code checks

Enable the `generators` pack to report code that a generator owns but that
someone changed by hand. Each finding names the generator command that fixes
it, so the next action is to rerun the generator, not to edit the file.

The pack reports findings and never blocks an edit or a commit.

## Declare the project's generators

Add this entry under `packs` in `.warden/config.yaml`, run `warden compile`,
and sign the policy change.

```yaml
- id: generators
  paths: []
  settings:
    generators:
      - name: routes
        paths: ["src/routes.generated.ts"]
        check: "npm run generate:routes -- --check"
        fix: "npm run generate:routes"
      - name: icons
        fix: "npm run generate:icons"
```

Each generator has these fields:

- `name`: the name its region markers use.
- `fix`: the command that reruns the generator. Every finding names it.
- `check`: a command that exits 0 when the generator's outputs are current
  and nonzero when they differ.
- `paths`: glob patterns for the whole files the generator writes. Declare
  `check` and `paths` together, or neither.

## What the checks report

- **Generator outputs** (`warden-generator-outputs`, commit and boundary
  tiers): when a changed file matches a generator's `paths`, Warden runs that
  generator's `check` from the project root. A nonzero exit is a finding that
  lists the changed files, the last lines of the check's output, and the `fix`
  command. A generator's check runs at most once per Warden run, and only when
  one of its files changed.
- **Region markers** (`warden-generated-region-markers`) checks that each region
  has matching markers and a declared digest.
- **Region digest** (`warden-generated-region-digest`) checks whether the marked
  content matches that digest. Both region rules run at edit and commit time.
  Selecting `warden-generated-regions` runs both in one scan. Explicit file
  selections and pack snapshots also check matching files that have no changes.

A changed file is a file that differs from the merge base of the check's base
branch and `HEAD`, including a deleted file and both names of a renamed file,
or an untracked file that Git does not ignore. The pack
asks Git for this list itself. When a run has no base, every tracked and
untracked file counts as changed.

## Mark a generated region

A generator that writes part of a file wraps that part in two marker lines.
Put the markers in a line comment or block comment. Only spaces and comment
punctuation (`/ # * ; % ! < { ( -`) may come before `warden:generated-`, so a
quoted string that mentions a marker is not one.

```ts
// warden:generated-begin icons sha256:<hash>
export const icons = ["add", "remove"];
// warden:generated-end icons
```

`<hash>` is the lowercase hex SHA-256 of the exact text between the two marker
lines: everything after the newline that ends the begin line, up to the start
of the end line. In Node.js:

```js
import { createHash } from "node:crypto";
const body = 'export const icons = ["add", "remove"];\n';
const begin = `// warden:generated-begin icons sha256:${createHash("sha256").update(body).digest("hex")}`;
```

Warden reports a region whose text no longer matches its hash, a begin marker
without a hash, a region that begins inside another region, and a begin or end
marker without its partner. A whole generated file can be one region.
