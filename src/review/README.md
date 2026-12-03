# Review history

## Record a round

Warden keeps a separate series for each repository, series ID, review target, and capability. A completed round names its predecessor. If two processes submit a successor to the same predecessor, both target the same numbered file. [Review history design](../../docs/design/2026-11-19-warden-review-history/README.md#record-completed-rounds)

The recorder writes and flushes a complete candidate in a private directory, then links it into the series. The first link publishes the round. A writer that finds the path occupied reads the saved round and compares its identity with the proposed round. Identical inputs and results return the saved round. A different entry produces a conflict. A caller that lost the response after publication can repeat the same request. [Round recorder](history.ts) · [Atomic record publication](../runner/evidence.ts)

The TLA+ model checks one successor slot shared by three writers. Two propose the same entry and one proposes a different entry. A writer can lose its response once after a successful link and retry. TLC checks that the published entry stays immutable, every response agrees with that entry, and every writer receives a result if enabled steps continue to run. The model assumes atomic filesystem links and complete reads. The CLI test exercises those operations in separate processes. [TLA+ model](../../models/review/ReviewRound.tla) · [Model configuration](../../models/review/ReviewRound.cfg) · [CLI integration test](../../test/cli/review-record.test.ts)

## Interfaces

- `getRound` loads a completed round by its series and validated round ID.
- `listRounds` reads a series in round-number order.
- `listRepositoryRounds` lists completed rounds belonging to one repository.
- `listRepositoryEscapeRounds` lists that repository’s rounds with recorded escapes.
- `recordRound` publishes a successor, returns a matching prior submission, or reports a conflict.
- `reviewState` applies reviewer-error rulings to the original findings.
- `reviewHistoryState` includes active escape confirmations with the round and its rulings.
- `reviewSignals` compares consecutive rounds for repeated findings and the configured round limit.
