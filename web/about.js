import { pageHeading } from "./dashboard-shell.js";
import { esc, href } from "./dashboard-format.js";
import { ruleExample } from "./rule-catalog.js";

export const aboutPage = () => `${pageHeading("About Warden", "Advisory checks for the projects you work on.")}
<article class="mod about-content">
<section><h2>What Warden does</h2><p>Warden records checks from edits, commits, and scheduled audits of published branches. It surfaces rule findings and setup problems while work continues.</p></section>
<section><h2>Packs</h2><p>A pack groups related checks and capabilities you can enable for a project. A check can need a tool, project configuration, or credentials in the runner. Open a project's Checks tab to see the checks and setup for each pack.</p><p><a href="${href("pack-catalog")}">Browse packs and adapters</a></p></section>
<section><h2>What an adapter does</h2><p>An adapter translates a normalized record into something that can run. A check adapter reads a Guardrail’s <code>implementation</code> and uses the named checker to return a verdict and findings. A review adapter prepares a review and translates the report into the same review record format regardless of the reviewer.</p>
<p>The <a href="${href("pack-catalog")}#skill-adapter-agent-skill">Agent Skill Generator</a> renders a Practice, Guardrail, or skill Capability as <code>SKILL.md</code>. Render a rule when needed with <code>warden skill render &lt;id&gt; --rule --harness claude</code> or select <code>--harness codex</code>. A skill Capability can combine multiple Practices and commands.</p></section>
<section aria-labelledby="check-timing"><h2 id="check-timing" tabindex="-1">When checks run</h2>
<p>A Guardrail lists its eligible tiers in <code>runs</code>. Warden selects rules from enabled packs for the tier it is running.</p>
<dl class="about-reference">
<dt>Edit</dt><dd>Trusted Claude Code edit hooks and the Codex patch hook run <code>edit</code> rules. For example, ESLint can flag comments, inline suppressions, and skipped tests in matching source files.</dd>
<dt>Commit</dt><dd>The Git pre-commit hook runs <code>commit</code> rules for the proposed commit. For example, the TypeScript Compiler reports type diagnostics.</dd>
<dt>Boundary</dt><dd>Run <code>warden audit --tier boundary</code> to evaluate <code>boundary</code> rules. Packs can run tests, validate project structure, check a model, or request a judgment. For a signed enrollment, <code>warden candidate</code> evaluates one boundary rule against exact base and candidate commits.</dd>
<dt>Published branch</dt><dd>When an enrolled ref such as <code>origin/main</code> advances locally, the daemon runs <code>edit</code> and <code>boundary</code> rules from the signed policy in a temporary checkout. Each receipt identifies the ref, commit, base, and enabled packs.</dd>
<dt>After the fact</dt><dd>The daemon checks watched repositories for missing commit verification and policy drift. At Claude Code session end, Warden records unresolved edit findings when the judged file still matches the recorded evidence. You can also publish an external check report for an enrolled ref with <code>warden publish</code>.</dd>
</dl></section>
<section aria-labelledby="check-methods"><h2 id="check-methods">How checks evaluate code and evidence</h2>
<dl class="about-reference">
<dt>Static analysis</dt><dd>ESLint inspects source syntax, TypeScript checks types, and graph rules inspect imports. These checks can report findings without running the application.</dd>
<dt>Runtime checks</dt><dd>The command adapter can run tests or builds. Warden can also validate recorded transitions against a state machine definition.</dd>
<dt>Models and proofs</dt><dd>TLC checks TLA+ models. Lean checks proofs, and Warden can compare implementation results with a proved model.</dd>
<dt>Judgment and review</dt><dd>The Jev and Laya Model Judgment adapter evaluates a question against selected inputs using a pinned model through System One. A review capability selects a <a href="${href("pack-catalog")}#catalog-review-adapter">review adapter</a> to prepare the review and normalize its findings.</dd>
<dt>Written guidance</dt><dd>An <code>instruction</code> rule describes a practice without invoking an execution adapter.</dd>
</dl></section>
<section><h2>How a rule runs</h2><p>Warden calls a rule a Guardrail. A pack groups Guardrails under practices that describe what to check and which paths to include.</p>
<pre class="rule-example mono"><code>${esc(ruleExample)}</code></pre>
<p>For the rule above, Warden selects <a href="${href("pack-catalog")}#adapter-eslint"><code>eslint</code></a> from <code>implementation</code>. The adapter runs <code>warden/no-comments</code> on matching files at edit and commit time. Warden reports any findings and tracks the run against <code>budgetMs</code>. Some adapters also read rule-specific <code>options</code>.</p>
<p><code>version</code> identifies the rule revision. During policy compilation, Warden checks that <code>mustFail</code> produces a finding and <code>mustPass</code> passes.</p></section>
<section><h2>Rule strength</h2><dl><dt>Deterministic</dt><dd>Code applies a check you can repeat, such as a compiler check, a lint rule, or a test.</dd><dt>Judgment</dt><dd>A model or reviewer evaluates a rule that calls for interpretation.</dd><dt>Prose</dt><dd>Written guidance describes what to do. A prose rule alone produces no automated test result.</dd></dl></section>
<section><h2>Tamper alerts</h2><p>Warden compares policy files, signatures, and check setup with their expected state. An alert points to what changed and what to inspect.</p></section>
</article>`;
