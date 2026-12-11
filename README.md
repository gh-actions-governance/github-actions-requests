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
other's comment. Request comments use the repository's `GITHUB_TOKEN` and are
attributed to `github-actions[bot]`. Comments previously posted by a PAT user
remain in history and are not deduplicated against the bot's comments.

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
The security workflow's request-detection job explicitly grants its
`GITHUB_TOKEN` `contents: read` for checkout and repository lookup, and
`issues: write` to read request issues and post progress comments. This
job-level grant works with a read-only repository token default and does not
grant write access to the other jobs or to sandbox and hosting repositories.

The scan and signoff workflows use a hybrid authentication setup. Configure
these Actions variables and secrets in the request repository:

| Name | Type | Purpose |
|---|---|---|
| `APP_CLIENT_ID` | Variable | GitHub App client ID. |
| `APP_PRIVATE_KEY` | Secret | Complete GitHub App private key, including PEM delimiters. |
| `GH_TOKEN` | Secret | User PAT for creating and finding forks; it must have access to the source and destination and be allowed to fork into the destination organization. |
| `ACTIONS_STEP_DEBUG` | Secret, optional | Enable additional Actions debug logs. |

Register an app and install it in the sandbox organization configured as
`FORK_OWNER` / `fork-owner`. Grant repository permissions: Administration
write (enable Dependabot), Contents write and Workflows write (inject CodeQL),
Actions write (dispatch and monitor it), Security events read (CodeQL results),
and Dependabot alerts read. Metadata read is implicit. Each job requests only
the permissions it needs and scopes its token to the identified fork. The
installation must have access to that fork before the job creates its token:
grant access to new forks automatically or arrange for an administrator to add
them; missing access fails the job. All-repository installation access includes
future repositories and is a significant trust decision. The app private key
can mint tokens for every installation and permission granted to the app, even
though these workflows narrow each token.

The request repository's `GITHUB_TOKEN` handles request issues and comments;
its commenting jobs explicitly request `issues: write`. No app installation
in the request or hosting organization is needed for these operations. The
hosting and sandbox forks still use `GH_TOKEN`, including fork discovery for
Dependabot. This is intentional: GitHub's [fork API](https://docs.github.com/en/rest/repos/forks#create-a-fork)
requires an app installed on the source account with source repository access
and on the destination account with access to **all** repositories; arbitrary
third-party publishers may not install it. A sandbox installation token does
not confer access to the request or hosting organization. Do not reuse the app
private key or installation token inside candidate workflows.

Installation tokens expire after one hour. The CodeQL job is limited to 50
minutes so an expired token cannot be mistaken for a completed scan; longer
scans are reported as unavailable. Failed token creation or insufficient
access also fails the relevant job rather than falling back to the PAT.
Test the setup against a separately authorized disposable environment before
production; the local trial does not exercise GitHub permissions or scans.

# New issue setup
Whenever a new issue is added to this repo, the `new-issue.yml` workflow is triggered. For a description of what it does, check this [blogpost](https://blogs.blackmarble.co.uk/rfennell/2021/10/15/automating-adding-issues-to-beta-github-projects-using-github-actions/).

These are the secrets that it uses:
|Name|Example value|Description|
|---|---|---|
|PROJECT_ACCOUNT|rajbos|Account name under which the project is linked to|
|PROJECT_NUMBER|2|The number of the project|
|PROJECT_TOKEN|ghp_*****************|A separate user token with access to the user project|

The existing project workflow targets a user-owned project using the older
`projectNext` API and is not migrated by this change. GitHub recommends a
user token for user projects and an app for organization projects; moving to
an organization project requires a separate Projects API migration.
