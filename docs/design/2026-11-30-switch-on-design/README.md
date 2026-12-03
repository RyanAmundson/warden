# Switch a pack on without setup

Status: proposed. Ryan, November 30, 2026: "Warden is a standalone black box
addition to projects. When it turns on, it needs to have everything it needs
or be able to get the information that it needs to fully work without a lot of
fuss. We should be able to go from rules to whatever needs to be functional
easily via a rule set and then adapters."

## Design record

### What happens today

Measured with the proof repository (`~/Code/warden-lab`) on Warden 0.1.22, at
machine load 37 to 41, with an empty bench cache. The bench cache is per
machine, and its key includes the pack's paths, so a project with other paths
starts cold again (`src/compiler/bench.ts`, `benchKey`).

| Pack | Examples | Benchmark, cold | Benchmark, cached |
|---|---|---|---|
| collection-folders | 1.1 s | 5.8 s | 0.4 s |
| principles | 4.4 s | 28.5 s | 0.3 s |
| architecture | 2.0 s | 120.4 s | 3.5 s |
| plugin-compliance | 11.5 s | 142.3 s | 0.2 s |

1. **Slow:** a compile with an empty cache benchmarks every enabled rule on up
   to 3200 generated files, and every compile runs every example. Both results
   mostly describe the Warden release, not the project.
2. **Refused by chance:** the benchmark judges wall-clock time, so load can make
   a rule look superlinear and refuse the compile. Six refusals appeared. The
   rules in the four refusals the lab retried compiled on a later attempt. In
   the first run, the lab did not retry.
3. **Refused by setup:** the dashboard adds `paths: ["**/*"]` and no settings
   (`editPacks` in `src/cli/pack-settings.ts`). Five of 20 packs then fail:

   | Pack | Cause |
   |---|---|
   | folder-contents | `folders` is required and has no default |
   | folder-json | uses a Term from collection-folders, which is off |
   | rxjs-declarative, signals | the folder-scope check runs although the conflicting pack is off (`checkScope` in `src/compiler/consistency.ts`) |
   | tla | needs the TLC JAR on this machine |
4. **One rule stops the run:** a pack command that exits 2 throws out of the
   adapter (`src/adapters/cmd.ts`), so every other rule's findings are lost.
   Idempotency and proofs do this until the project holds a spec.
   Reproduced: with idempotency on and no spec, a blocking-call violation that
   the performance rule reports by itself is not reported.
5. **On but idle:** unit-layout skips its rules when no Unit is declared, and
   generators has an empty default. The dashboard still says On.

### Design

A pack holds rules. An adapter turns a rule into something that runs. Between
them, one resolver turns what a pack needs into what the project has.

    rule set (pack)  ->  resolver (needs + project facts)  ->  adapter  ->  finding

1. **Admit at release.** Warden's release runs the examples and benchmark for
   every bundled pack and ships the result, keyed by pack content hash. A
   project compile runs them only for its own local packs. Bundled examples
   use the project's paths today to pick where an example file sits. The release
   run uses default paths, so a project path that excludes a rule's files needs
   its own quick check that the rule still matches something.
   Settings that change a rule's options still compile in the project.
2. **Count work, not seconds.** At release, a scaling verdict that fails on time
   is reported for a person. It never refuses a project's compile.
3. **Declare needs in the pack.** A pack lists each need as data: another pack,
   a file pattern, a tool on the machine, a setting. Each adapter adds its own,
   such as `tsc` needing a `tsconfig.json`.
4. **Resolve needs from the project.** The resolver reads tracked files and
   `package.json`, fills what it can, and records where each value came from.
   It switches on a required pack. It proposes a value rather than guessing
   where more than one fits.
5. **Give each rule one state:** off, active, or waiting. Waiting names the one
   thing it lacks and starts by itself when that thing appears. A waiting rule
   is never an error and never counts as a pass.
6. **Isolate each rule.** A rule that cannot run reports that for itself. The
   other rules still run and report.

### Order of work

1. Isolate each rule (4 in the first list). Smallest change, worst defect.
2. Admit at release. Removes nearly all switch-on time and the chance refusals.
3. Check folder scopes only when both conflicting packs are on.
4. Add needs, the resolver, and the waiting state.
5. Show the state and the missing thing on the dashboard.

### Proof

In the proof repository, with one click and no settings: every pack compiles in
under 5 s, every rule is active or names what it waits for, and no rule hides
another's finding.

### Built

Decisions made while building:

- Release admission runs in `test/bundled-packs.scaling.test.ts`. The release
  script runs it first. A machine without Lean or TLC reports those two packs
  as skipped.
- A bundled pack is trusted by where it is loaded from, not by a shipped result
  keyed by content hash. The lock already hashes every pack file.
- The check that a bundled rule still matches a file in the project is not
  built.
- A type rule waits for `tsconfig.json` and then for a compile, because the
  lock must pin that file.
- Two packs that conflict still need folder scopes when both are on. Each one
  alone switches on with one click.

### Open

- Whether Warden ships tools it can, such as the TLC JAR, or waits for them.
- Edit-time budgets: no edit run exceeded 2 s at load 36 to 46, and 20 of 29
  did at load 53. This design does not change that.
- Not measured: an idle machine, and whether a pack that compiles with one
  click then does useful work with no settings.
