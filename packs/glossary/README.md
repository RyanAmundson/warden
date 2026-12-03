# Check glossary terms in agent replies

## Enable the glossary

Add `{ id: glossary, paths: [] }` to the packs in `.warden/config.yaml`, then run `warden compile`. Install the matching Warden CLI and harness plugin. In Codex, review and trust the plugin hooks. The pack applies to conversations in the project, including turns with zero tool calls.

Define each project concept once in an enabled pack's `terms`. The `id` names the concept, the `definition` explains its meaning, and `bans` lists literal substitutes. For example:

```yaml
terms:
  - id: receipt
    definition: The immutable record of one completed review.
    bans: [review-slip]
```

## Review agent replies

At `Stop`, Warden checks agent prose for listed substitutes using case-insensitive word boundaries. The chat's harness selects the transcript format. Enabling the pack sends this turn’s agent prose, preceding user prompt, and glossary to an available reviewer using the host’s configured credentials.

At session startup or when the daemon starts watching an enabled project, Warden checks available reviewers with a small synthetic glossary review. It prepares a primary and, when capacity permits, a standby. Run `warden reviewers` to see the verified accounts and any setup errors. Startup results are shared for 15 minutes. If a reviewer fails during a turn, Warden tries the verified standby and skips the failed reviewer for the rest of that interval. After restoring capacity, use `warden reviewers --refresh` to check immediately.

Warden discovers authenticated accounts through `agent-pool` when installed. Otherwise, it checks the installed Codex and Claude Code CLIs. To use a different agent, set `WARDEN_REVIEW_RUNNER` in the host environment to a trusted executable. This selects that executable as the sole reviewer. It reads the brief from stdin and writes a JSON object to stdout. Use `{"findings":[]}` for a clean review. Each finding requires `kind` (`misuse` or `invented-term`), an exact `phrase` from the reply, the canonical `term` ID, and a `reason`.

The reviewer reports a term used for the wrong concept or a competing name for a defined concept. Each finding cites a phrase in the agent's prose and a project term. Ordinary descriptions can use ordinary language. Warden excludes Markdown code blocks, inline code, block quotes, and quoted prompt text. When the hook cannot recover the exchange from the transcript, it checks the final assistant text and records the context limitation.

The stop hook returns immediately after dispatch. Its message gives the local review path under `$WARDEN_HOME/glossary` (default `~/.warden/glossary`). A completed record contains the deterministic matches and the semantic findings. A reviewer failure preserves the synonym matches and records the error. The next prompt in the same chat receives completed advisories. A clean review adds no prompt context. Every hook exits zero.

To turn off the pack, set `enabled: false` on its config entry and run `warden compile`. This removes the compiled glossary from the hook directory.
