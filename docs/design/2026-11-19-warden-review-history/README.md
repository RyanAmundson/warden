# Review history

The [Capabilities plan](../2026-11-19-capabilities-first-slice-plan/README.md) keeps
`warden review brief` and `warden review triage` stateless. The controller owns
the invocation and the native report. A separate recording step can add history
after it can validate and persist the records below. Existing review callers
can continue to use their reports and previous-round inputs.

## Design record

### Record completed rounds

A review series covers one configured repository, one Unit or other named
review target, and one Capability. The controller supplies a stable series ID
from its existing change record. A new head in the same change keeps the same
series. Separate changes to the same Unit have separate series. Worktrees sharing a Git common directory
share a history, while unrelated checkouts that use
the same project name do not.

A completed round references its series and the previous completed round. It
records the exact base and reviewed head commits, target, Capability, adapter,
Warden release, resolved review settings, and digests of the requirements and
native report. Store the normalized findings with their original numbers,
kinds, evidence, and locations. Store the exact UTF-8 native report so an independent reviewer can reproduce
normalization. The recorder validates the
reported head through the Capability's existing adapter and recomputes triage
from the recorded commits. Use the committed diff from the previous completed
head, or the base for the first round. Preserve any additional adapter input
needed to reproduce the result. The stateless CLI still supports its existing
worktree-aware triage. A missing report, a stale head, or an operational verdict can be
recorded as an attempt. An attempt cannot count toward a completed round.

Use one append-only record per completed round. A retry returns the prior
record only when the series, predecessor, and all immutable inputs match,
including the report digest, commits, requirements, adapter inputs, and review
settings. If a submission names the same predecessor with different inputs or
result, report a conflict and require the caller to reload the series. The
storage operation must check those conditions and write the record together,
including across processes. The caller cannot choose the round number. It
follows from the previous accepted record.

### Record or inspect a round from the CLI

Recording requires Git 2.41 or later to use the compared commit’s attributes.

```bash
warden review record --series "$change_id" --target "$unit" --capability "$capability" \
  --base "$base" --head "$head" --requirements requirements.md --report report.txt
warden review history --series "$change_id" --target "$unit" --capability "$capability"
```

For a subsequent round, add `--previous-round "$round_id"` to the recording
command. Pass any adapter-specific scope, such as `--pull-request` or
`--component`, alongside the report. The recorder prints JSON and exits with
0 for pass, 1 for blocking findings, or 2 when no round could be recorded.
To retrieve immutable inputs and the native report, add `--round "$round_id"`
to the history command. The history lives in Warden's local data directory.

Set `roundLimit: 4` in the Capability's `review` block to flag a fourth
completed round that still has blocking findings. Use the returned escalation
signal to send that round and its blocking findings to the designated reviewer
or repository owner.

Record a reviewer error using the completed round ID and original finding
number:

```bash
warden review rule --series "$change_id" --target "$unit" --capability "$capability" \
  --round "$round_id" --finding 2 --role independent-reviewer \
  --actor "$reviewer_id" --reason "$rationale" --evidence "$evidence_reference"
```

The controller supplies the identity of the reviewer or repository owner who
made the ruling. Warden records the attribution locally. The history summary
returns it in `signals.reviewerErrors` and excludes that finding from current
recurrence and escalation. The full saved round, its verdict, and the exit
status of the original recording stay available. A repeated submission with
the same details returns the existing ruling.

### Derive signals from the records

| Signal | Evidence required | Next action |
| --- | --- | --- |
| Reviewer error | An identified independent reviewer or the repository owner rejects a specific finding and records the rationale and evidence. | Return that finding and the ruling to the controller. Preserve the original report and leave unrelated findings in effect. |
| Repeated finding kind | The same normalized kind appears in two consecutive completed rounds for the same series. Exclude findings with a recorded ruling of reviewer error. | Ask the controller to address the repeated kind with the findings from both rounds. Keep the ordinary finding verdicts. |
| Round limit | The series reaches its configured completed-round limit and still has blocking findings. The plan's fourth-round case uses a limit of four. | Ask the controller to route the series and unresolved findings to the repository owner or designated reviewer. |

The controller can show these signals alongside the triage result. Retries of
one report and malformed or stale reports cannot increase the round count. A
later ruling changes which findings count toward current signals without
changing the original round. Review settings that affect escalation belong in
the Capability's approved configuration.

### Feed learning from confirmed findings

To record a finding as an escape, have an independent reviewer or repository
owner confirm the finding and name its Practice.

```bash
warden review confirm --series "$change_id" --target "$unit" --capability "$capability" \
  --round "$round_id" --finding 2 --practice "$practice_id" --role independent-reviewer \
  --actor "$reviewer_id" --reason "$rationale" --evidence "$evidence_reference"
```

The controller supplies the confirming reviewer identity, as for a
reviewer-error ruling. The Practice must be configured in the repository.
Warden stores the first confirmation with the exact reviewed head, finding
number, Practice and supporting evidence. Retries and confirmations from
different reviewers return the same record. Separate Practices and findings
retain their own confirmations.

`warden review history` returns the active confirmations in
`signals.escapes` under their source rounds. An error ruling excludes the
finding's confirmations from that list and preserves the stored records.
Malformed and operational reports cannot supply a completed round.

Run the following command to get one Add proposal per Practice with active
confirmations in this series.

```bash
warden review proposals --series "$change_id" --target "$unit" --capability "$capability"
```

The command prints JSON records with the supporting confirmations, including
their round, reviewed head, finding number and evidence reference. A
reviewer-error ruling removes the affected evidence from future output. The
command reads the existing records and leaves policy changes to the approval
process described in the [learning layer](../2026-11-18-warden-guardrail-framework-design/README.md#the-learning-layer).

Omit all three scope flags to run `warden review proposals` for the Git
repository. The query combines active confirmations across change series,
targets, and Capabilities into one Add proposal per Practice. Each confirmation
includes its series, target, and Capability alongside the round ID and head.
Linked worktrees share the repository's history. Separate clones have their
own history.

New confirmations record the series owner before writing the confirmation.
That lets Warden skip rounds from a separate repository even if their contents
are damaged. Existing confirmations are read using their round's ownership.
If a round predates the ownership record and Warden cannot identify its
repository, restore the round from backup before running a repository-wide
query. Reconfirming a finding in an intact round also saves its series owner
and returns the original confirmation.

### Acceptance

1. Replaying the same scope and report or racing two writers leaves one
   completed successor. A different base or requirement digest cannot reuse it.
2. Two changes to the same Unit cannot count toward each other's round limit.
3. A stale report and an operational attempt leave the next round number
   unchanged. A passing fourth round does not escalate.
4. An upheld reviewer error removes the affected finding from current
   recurrence and learning queries while preserving its source record.
5. Two independent confirmations of one finding and Practice contribute one
   escape. Repeated ingestion of either leaves one escape.
6. Existing brief and triage invocations keep their output and exit status and
   leave history unwritten.
7. Two worktrees at the same commits yield the same recorded verdict even
   when an untracked file exists in only one of them.
