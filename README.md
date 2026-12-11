# GitHub Actions Requests
This repository is meant to hold the setup for requesting actions to be used internally, for example together with the [Internal Actions Marketplace](https://devopsjournal.io/blog/2021/10/14/GitHub-Actions-Internal-Marketplace).

# Process description
1. User creates a new issue in this repo
1. The review team gets a notification about the new issue (using this action: [issue-comment-tag](https://github.com/devops-actions/issue-comment-tag))
1. After manual review, the review team labels the issue with `security-check`
1. The workflow `Issue labeled security scan` is triggered, executing several automated checks.
1. A progress comment links to the request workflow run, and the results of all the checks are added back into the request issue. The run link opens the latest attempt when a workflow is rerun.
1. After reviewing the results and approving them, the action repo can be forked into your actions organization and users can start using them.

New forks are named `<upstream-owner>__<upstream-repository>` to keep the source
visible in the destination name. They remain GitHub forks linked to the
canonical upstream repository; workflows use the API's parent relationship
rather than parsing the destination name. An existing fork of the same upstream
is reused under its current name and is not renamed. If the destination name
belongs to an unrelated repository, or multiple forks of the same upstream
exist in the destination organization, the workflow stops rather than creating
or selecting an ambiguous repository. A generated name over GitHub's
100-character repository-name limit cannot be used for a new fork, but an
existing fork can still be reused. Fork creation is asynchronous: the workflow
waits up to five minutes for the fork's default branch before continuing.

Automated comments are tracked separately for request detection, security results,
Dependabot results, and final signoff. Consecutive identical results from the same
automation account are not posted again; changed results remain as history. Run
links are ignored when comparing security-check comments, so a skipped duplicate
keeps its earlier run link. Existing unmarked comments are not modified. The
check is best-effort: simultaneous runs can both post before either sees the
other's comment. The `GH_TOKEN` used for comment posting must be a user token
that can read the authenticated user and list and create issue comments.

# Video explanation
[![YouTube Link](./src/github-actions-request.png)](https://youtu.be/hYvFrlzeU8o)

# Checks
Currently we run the following checks:
- Has the repo been setup with a CodeQL workflow?
- Has the repo been configured with Dependabot updates? 
- If we fork the repo and enable Dependabot, do we get Security Alerts? 
- If we fork the repo and enable CodeQL, do we get Security Alerts?
- Which source languages GitHub Linguist detects in the requested action? This list does not confirm CodeQL coverage.
- Which detected languages were selected for CodeQL, and which per-language scans completed successfully? Partial and failed runs are reported separately.
- For container actions described by root metadata, we run a [Trivy](https://github.com/aquasecurity/trivy) image scan when the image is `Dockerfile` or a `docker://` reference; other image paths are unsupported. Counts cover LOW/MEDIUM and HIGH/CRITICAL vulnerability and secret findings from its JSON report; UNKNOWN severities are not included. Failed or invalid scans are unavailable, not zero findings. Building a local Dockerfile executes untrusted build instructions and requires an isolated runner.

# Manual action review with Microsoft APM

The optional `github-action-security-review` skill is pulled in with
[Microsoft Agent Package Manager](https://microsoft.github.io/apm/).
With APM installed (setup verified with version 0.39.2), run from the repository
root:

```shell
apm install --frozen --only apm --no-trust-bin
```

Commit `apm.yml` and `apm.lock.yaml`, not `apm_modules/` or the generated
`.agents/skills/github-action-security-review/` directory.
The manifest selects only the skill subfolder at upstream commit
[`063f116ce826362d1bd39c2a4277b9c54b7da3ef`](https://github.com/devops-actions/alternative-github-actions-marketplace/tree/063f116ce826362d1bd39c2a4277b9c54b7da3ef/.github/skills/github-action-security-review)
from devops-actions/alternative-github-actions-marketplace, under its
[CC0 1.0 Universal dedication](https://github.com/devops-actions/alternative-github-actions-marketplace/blob/063f116ce826362d1bd39c2a4277b9c54b7da3ef/LICENSE).
APM carries the upstream license into the installed skill. The lockfile records
the resolved commit and content hashes. Installation downloads skill instructions
and references from GitHub; it does not review or execute a candidate action.
No workflow invokes this skill.

Deliberately ask your agent to use `github-action-security-review` with an
authorized local snapshot, exact target commit and scope. Follow its read-only
safety boundaries: treat target code and issue text as untrusted, do not execute
candidate code, upload review data or grant additional credentials. Optional
network lookups and scanners need separate authorization. Review the report and
its limitations yourself; it supplements rather than replaces scanners and
human signoff. Installation or a clean report does not mean approval or safety.

For updates, inspect the upstream skill and references at the proposed commit,
change the manifest pin, run `apm install --only apm --no-trust-bin`, and review
the lockfile and installed-content diff before committing. Do not edit generated
skill files: a frozen install reproduces the upstream copy. This pinned copy
contains an outdated Docker documentation URL; the current guide is
[Creating a Docker container action](https://docs.github.com/en/actions/tutorials/use-containerized-services/create-a-docker-container-action).

# Configuration
For configuration of the workflows in this repository, we use the following secrets:

|Name|Example value|Description|
|---|---|---|
|ACTIONS_STEP_DEBUG|true|Get additional debugging logs in Actions|
|GH_TOKEN|ghp_*****************|GitHub Token with enough access to fork the repos into a specific org|

# New issue setup
Whenever a new issue is added to this repo, the `new-issue.yml` workflow is triggered. For a description of what it does, check this [blogpost](https://blogs.blackmarble.co.uk/rfennell/2021/10/15/automating-adding-issues-to-beta-github-projects-using-github-actions/).

These are the secrets that it uses:
|Name|Example value|Description|
|---|---|---|
|PROJECT_ACCOUNT|rajbos|Account name under which the project is linked to|
|PROJECT_NUMBER|2|The number of the project|
|PROJECT_TOKEN|ghp_*****************|A token with access to add issues to the project|
