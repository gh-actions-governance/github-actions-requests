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

# Repeatable security tests (not approval)

Use the **Repeat an action security test** issue form, not the normal request
form. A maintainer with repository `write`, `maintain`, or `admin` permission can
open it or comment exactly `/test-action` on the open test issue. Each authorized
attempt resolves `uses: owner/repository[@ref]` to an exact public source commit
and creates a **new non-fork** repository named
`security-test-<issue>-<run>-<attempt>` in the dedicated test organization.
The same action can already have real requests, labels, results and sandbox
forks: none are reset, deleted, reused, or synchronized by this lane. Concurrent
attempts use different repositories and comments. There is no shared action
status to clear.

The test issue cannot enter the normal `security-check`,
`load-dependabot-alerts`, or `final-signoff` fork paths. Do not remove its test
title or request-mode field; use a separate normal request for a real review.
No test workflow applies an approval label, invokes final signoff, or promotes
anything to the hosting organization. A completed test is not a safety verdict
or a replacement for human review.

## Administrator setup and credential check

This lane is opt-in and separate from the ordinary request workflows. It uses
CodeQL's default-setup API and its returned validation run ID, not injected
workflows or the advanced-setup helpers in
[#64](https://github.com/gh-actions-governance/github-actions-requests/pull/64).
It reuses the paginated Dependabot collector but does not invoke the ordinary
Dependabot workflow.

1. Choose a **dedicated disposable GitHub.com organization**, separate from the
   request and production organizations, with no production access, organization
   secrets, private-network runner connectivity or self-hosted runners for these
   tests. Public snapshot repositories are retained and consume storage and
   Actions minutes. Review the source license and redistribution permission
   first; unknown licenses, private sources, and action subpaths are rejected.
1. Create a protected `security-tests-execution` environment in this request
   repository with required reviewers, trusted deployment branches, and **no
   secrets**. This approves source inspection and possible Dockerfile execution
   on a disposable standard GitHub-hosted runner.
1. Create a protected `security-tests` environment, also restricted to trusted
   deployment branches and required reviewers, for control jobs only. Configure
   its `SECURITY_TEST_REPO_TOKEN` secret to a PAT that can create public
   repositories, administer Actions settings, and push source snapshots **only
   in the disposable organization**. The production fork PAT is not needed.
   Configure a test-only App installation using variable
   `SECURITY_TEST_APP_CLIENT_ID` and secret `SECURITY_TEST_APP_PRIVATE_KEY`;
   the test lane never falls back to the ordinary `GH_TOKEN` or `APP_*`
   credentials. Grant Administration write, Actions write, Contents read,
   Security events read, Dependabot alerts read,
   and implicit Metadata read. It must gain access to each newly created test
   repository before token creation. All-repository installation access includes
   future repositories; use it only in the dedicated disposable organization.
1. Create a `security-tests-cleanup` environment with trusted deployment-branch
   restrictions and the test App's `SECURITY_TEST_APP_CLIENT_ID` /
   `SECURITY_TEST_APP_PRIVATE_KEY`, but
   **no required reviewers or wait timer**. Its trusted cleanup job requests
   only repository-scoped Administration write and Actions write, so it can
   disable Actions and cancel unfinished runs after scan failure, skipped jobs,
   or a timeout without waiting for another approval. Do not put PATs or
   production credentials in this environment.
1. Set request-repository variable `SECURITY_TEST_OWNER` to that organization.
   Administrators must actually configure all three environments before setting
   `SECURITY_TESTS_ENABLED=true`: a YAML environment name alone does not enforce
   reviewers. The App private key and PAT are never passed to candidate code.
1. For a credential-only check, explicitly authorize and create an empty
   disposable `security-test-probe-<name>` repository there and set repository
   variable `SECURITY_TEST_PROBE_REPOSITORY` to its name. Run **Check isolated
   security test App credentials** from the default branch and approve its
   environment. It mints the same repository-scoped App permissions and performs
   only repository/Actions-settings reads; it does not dispatch a scan, change a
   setting, import source, or exercise the PAT. Missing/invalid credentials and
   inaccessible installations fail rather than falling back to another token.

No live credential check, scan, repository creation, settings change, or
promotion was performed to develop this feature. Running either workflow is a
separate, explicit authorization for the configured disposable targets.

## Running and repeating a test

After setup, fill in the test issue form with, for example,
`uses: owner/repository@<reviewed-ref-or-commit>`. Opening it as a maintainer starts
the test; another author must wait for a maintainer to comment `/test-action`.
Approve the environment gates after checking the exact source SHA in the
`prepare` job. Subsequent `/test-action` comments start entirely fresh attempts
on the same issue. The **Isolated action security test** manual workflow also
accepts an open test issue number.

Use **Re-run all jobs**, not **Re-run failed jobs**, when using GitHub's rerun UI.
Partial reruns that retain an earlier attempt's destination or correlation are
rejected before minting the scan token or creating/publishing a snapshot.
Reporting-only reruns are explicitly marked stale rather than presented as a
fresh full test. Cleanup likewise refuses stale partial reruns; if an earlier
cleanup was unverified, an administrator must inspect and disable Actions on
that earlier repository manually. To pin multiple attempts to identical source, use the full
commit SHA; a moving tag or branch can resolve differently next time.

| Stage | What the test actually does |
|---|---|
| Source inspection | Checks the original exact source snapshot for root action metadata, `.github`, workflows, Dependabot configuration and CodeQL setup, using the existing scanner. GitHub Linguist selects the supported CodeQL languages at that revision. |
| Trivy, when applicable | Uses the existing JSON-report scanner for root Docker actions with `Dockerfile` or `docker://...` metadata. Building a Dockerfile executes untrusted instructions on the credential-free disposable inspection runner. Other image paths, missing tools and invalid reports are failures/unavailable, not zero findings. |
| Fresh test repository | Disables Actions before publishing source. Imports tracked Git objects without checking out or executing candidate code in the credentialed control job. Removes upstream workflows, scheduled Dependabot configuration and auto-loaded CodeQL configuration **only from the new snapshot**; no workflow is injected. The synthetic root commit has no upstream history; other tracked source/license files remain. Existing forks are never consulted or modified. |
| CodeQL default setup | Allows only the official checkout/CodeQL actions, temporarily enables Actions, and configures default setup with the selected languages and a standard GitHub-hosted runner. Polls the exact run ID returned by that API and requires matching repository, snapshot SHA, branch, successful conclusion, configuration and fresh per-language analyses. Reused configurations, inherited custom CodeQL configuration properties, missing run IDs, stale or delayed analyses, failed scans and unsupported languages cannot become clean results. Managed analysis can process untrusted source only in the disposable repository, never with the App key or PAT. |
| Dependabot | Enables vulnerability alerts, then observes them **after Actions shutdown is verified**. Inventories tracked snapshot manifests/lockfiles, corroborates exact supported package identities against an asynchronously exported GitHub SBOM, and polls all alert states with bounded backoff. Keeps open, dismissed, auto-dismissed and fixed findings separate, including package, manifest, advisory and timestamps. Readiness remains **UNVERIFIED** even with an empty response or corroborated graph; neither proves advisory processing completed. |
| Independent lockfile scan | On a separate secret-free runner, copies only allowlisted regular tracked lockfiles from the original source SHA into a temporary directory. Runs pinned Trivy with offline dependency resolution, no package installation or lifecycle scripts, and trusted empty config/ignore files. Records scanner/database identity, raw JSON, findings and missing/unsupported coverage. This is separate from Dependabot and the container scan. |
| Actions cleanup | After CodeQL finishes or fails, disables Actions, cancels unfinished runs, waits for them to stop and reads the setting back **before waiting for native Dependabot**. If shutdown cannot be verified, native observation is skipped. An independent `always()` job with a fresh cleanup token handles timeout/skipped-job recovery. Repository IDs are checked before changing settings. Failed cleanup is a visible failure, never an assertion that Actions are off. |
| Reporting | Appends attempt-specific results, cleanup status and run links to this test issue; original source-inspection outputs and Trivy JSON are in the request run's artifact. A separate `security-test-evidence` JSON artifact records both SHAs, source repository, request issue/run/attempt, scanner applicability/results, excluded paths and cleanup status, with `test_only: true` and `promotion_authorized: false`. Inspection failure does not prevent independent CodeQL/Dependabot attempts. Approval and promotion are deliberately excluded. |

This is the full **applicable automated test path**, not an end-to-end approval
or a complete security assessment. GitHub offers no completion proof for
Dependabot advisory processing here; review the new repository's dependency
graph and alerts later if results are delayed. Container scans do not establish
CodeQL coverage, unsupported languages are explicit, and the original source
SHA differs from the sanitized CodeQL snapshot SHA. Submodules and Git LFS
contents are not materialized, and source under the removed automation/config
paths is not included in CodeQL coverage. Runtime downloads, bundled code, malicious
behavior, source license obligations and production usability still require
manual review. Organization policies or unavailable hosted tools can block a
stage. The scan job is bounded to 45 minutes; cleanup has its own token/job.
Default setup does not attest to the original upstream SHA or authorize
promotion of an upstream fork. How production signoff binds scans to a promoted
commit is a separate, unresolved publication design, not decided by this test
lane.

The test organization must not automatically apply other security configurations,
custom CodeQL properties or untrusted repository-creation automations. Default
setup configuration is retained for inspection, but Actions are turned off:
no further Actions-based scans should run unless an administrator deliberately
re-enables them. Native Dependabot processing can continue with Actions off.
There is no promise of cleanup after a hard workflow
cancellation, revoked credentials or a GitHub outage. If the cleanup job fails
or is not scheduled, treat Actions state as unverified, inspect the named test
repository and disable Actions explicitly before doing anything else.

Repository-name collisions fail closed: the workflow never reuses or deletes a
repository, even after an interrupted attempt. Failed publication leaves the
new repository disabled for Actions where possible; inspect the failed run and
its attempt-specific repository name. An administrator must deliberately review
and remove retained disposable repositories when no longer needed; there is no
automatic cleanup or permission to delete other repositories or findings.
Normal issue-open project/notification workflows may still run as usual.

### Dependency evidence and positive control

The `dependabot-evidence-<run>-<attempt>` artifact contains the complete native
observation, pinned snapshot SHA, tracked manifest/blob identities, graph
coverage and detailed alerts. The issue comment and main evidence artifact
contain a bounded summary. Collection uses at most eight observations within
a five-minute budget, with exponential backoff and rate-limit headers. A
rate-limit delay beyond the budget ends observation rather than sleeping
indefinitely. API calls in flight can add their request timeout. Inventory,
SBOM and alert API failures are explicit; previous observations may be retained
as evidence but do not override an unavailable final status.

Results distinguish `findings-observed`, `no-findings-observed` and `unavailable`,
with an observation-limit flag. **No result is called a passed/clean Dependabot
scan.** Dismissed and auto-dismissed alerts are not silently treated as fixed.
The [asynchronous SBOM export API](https://docs.github.com/en/rest/dependency-graph/sboms)
corroborates graph contents only: export completion does not attest to the
snapshot SHA or completion of advisory evaluation. Snapshot branch identity is
checked throughout. An unchanged branch is not a substitute for that missing
GitHub attestation.

Native graph corroboration currently extracts exact package identities from
npm lockfile v1/v2/v3 and npm shrinkwrap files. Other recognized manifests and
lockfiles, linked/workspace packages, unresolved versions, oversized files,
symlinks and missing graph packages remain visibly unverified/partial. The
recognized filename list is in `src/dependency-inventory.js`; absence of a
recognized manifest does not prove absence of dependencies. Dependencies in
removed workflows, vendored/bundled code and runtime downloads are not covered
by this inventory.

The independent `dependency-scan-<run>-<attempt>` artifact instead binds Trivy's
static lockfile report to the **original source SHA**. It includes the raw
report, scanner version and vulnerability-database metadata. Recognized
lockfiles without package results are unverified, not zero findings; manifests
without supported lockfiles are partial. Trivy does not install dependencies,
build projects, run package scripts or read candidate scanner policies. It
still processes untrusted data and downloads its vulnerability database, so it
runs only on the secret-free disposable runner. The timestamped database and
coverage limitations matter even when no vulnerabilities are observed.

For an explicitly authorized integration check, dispatch **Check isolated
Dependabot positive control** from the default branch after the same
environment/App/PAT setup. Approve only the named new
`security-test-1-<run>-<attempt>` disposable target. It publishes only two inert
fixture files as real manifests in that new repository, with Actions disabled
before publication; it never installs or executes their vulnerable dependency.
The fixture pins lodash 4.17.20 and requires open advisory
`GHSA-35jh-r3h4-6jhm` on root `package-lock.json`, plus corroborated graph coverage.
Failure, timeout, dismissal, wrong package/path, or unavailable evidence fails
the positive control. The original fixture names end in `.fixture`, so ordinary
dependency discovery in this request repository does not treat them as package
manifests. Candidate snapshots are never modified to include this canary.

The canary has its own artifact and independent cleanup job, remains isolated
from real issues and production signoff, and retains its repository for manual
administrator cleanup. Use **Re-run all jobs** for a fresh attempt. A successful
positive control proves only that this known advisory was visible for this
fixture, not that any other repository or ecosystem finished processing.
The fixture advisory must be maintained if GitHub's advisory data changes.
No live canary, dependency database download, or candidate scan was run while
developing these changes.

For safe local checks without credentials, GitHub writes, or candidate
execution:

```shell
node --test
node .github/skills/request-process-trial/scripts/trial.js
```

The `Request repository CI` workflow runs both checks on pull requests and
pushes to `main`, without production secrets. Its `Request CI required check`
job fails unless both jobs succeed. After this workflow is merged and has run
on `main`, a repository administrator can add `Request CI required check` as
a required status check in branch protection or a ruleset, preserving any
existing protections. Until then, it is not enforced.

These are mocked control-flow tests and a disposable local snapshot/parser
trial, not evidence that remote permissions, Trivy, CodeQL or Dependabot worked.
The [marketplace blog](https://github.com/rajbos/rajbos.github.io/blob/main/_posts/2021-10-14-GitHub-Actions-Internal-Marketplace.md)
should link to this test lane and distinguish disposable snapshots, asynchronous
Dependabot observations, and manual production signoff; it is not changed here.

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
