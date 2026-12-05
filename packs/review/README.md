# Change review

## Configure the pack

Configure the test paths and command under the review pack settings. Configure the build command and output when the tests depend on compiled code.

## What the checks report

The review checks report whether new tests pass on the change and demonstrate the regression on its base. The pack also supplies the change review skill.

Set `auditRequirements` to repository-relative paths of tracked requirements when enabling independent review for a project. Running `warden audit-packs --base <ref>` on a clean checkout sends those documents, the committed diff, commit messages, and enabled practices to the host's reviewer. Choose a base that includes the whole proposed change. The reviewer assesses requirements coverage and whether changed files keep one responsibility. The audit records its identity, input digest, assessments, findings, and reviewed commits separately from the test results. Missing inputs, unavailable reviewers, and incomplete gates are reported explicitly. Each finding is advisory.

The independent reviewer accepts up to 384 KiB of serialized evidence per comparison. If the evidence exceeds that limit, Warden records an error for the full comparison. It does not shorten the diff or move the base.
