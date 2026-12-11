# Proposed production scan evidence contract

This is preparation for a future production scan producer and signoff gate.
It is **not implemented**, an approval, or an instruction to enable the
existing scan workflow. No current artifact or issue label establishes this
contract. The hosting organization continues to receive GitHub forks only
after human approval; isolated snapshots are scanning inputs, not production
publications. A fork alone does not establish that its contents are approved.

## Why the current results cannot supply this record

The request parser reports the requested `uses` string, but the security scan
clones the repository's default branch independently in multiple jobs rather
than resolving and sharing the requested immutable revision. The sandbox fork
can already exist at a different revision. CodeQL then changes its branch to
inject a workflow; its correlated run and analysis SHA identify that changed
branch, not the original upstream commit. Workflow deletion errors are caught
in the existing injection code, so removal is not established by its success.
The Trivy job can build an untrusted Dockerfile, and its image reference or
build dependencies can be mutable. Dependabot is collected separately, with
no proof that its asynchronous observations are complete or tied to a request
revision. A common production evidence record assembled from these outputs
would assert a relationship that has not been demonstrated.

PR #67 proposes a fork source-revision preflight; it does not bind all scanners
or promotion to one revision. PR #69 proposes a distinct disposable test lane
and explicitly marks its evidence test-only and non-authorizing. Neither is a
production evidence producer. Integrate changes affecting their files only
after coordinating their actual merged revisions; do not copy test evidence
into a production record or treat its presence as signoff.

## Proposed version 1 record

The following is a **proposed JSON shape**, not a deployed schema or an
example of a successful run. Values shown as `null` are unknown, not zero,
empty, successful, or not applicable. A future schema must reject unknown
versions and malformed or ambiguous values. Persist each request run and each
attempt separately; never overwrite an earlier attempt with a later one.

```json
{
  "schema_version": 1,
  "purpose": "production-scan-evidence",
  "request": {
    "repository_id": null,
    "repository": null,
    "issue_number": null,
    "workflow_run_id": null,
    "workflow_run_attempt": null
  },
  "source": {
    "repository_id": null,
    "repository": null,
    "requested_uses": null,
    "resolved_commit_sha": null,
    "resolution_status": "unavailable"
  },
  "snapshot": {
    "repository_id": null,
    "repository": null,
    "commit_sha": null,
    "derivation_status": "unavailable",
    "exclusions": null,
    "changes": null
  },
  "scanners": [
    {
      "name": "codeql",
      "applicability": "unknown",
      "outcome": "unavailable",
      "subject": "sanitized-snapshot",
      "subject_commit_sha": null,
      "run": null,
      "details": null
    }
  ],
  "provenance": {
    "producer_workflow_ref": null,
    "producer_workflow_sha": null,
    "record_digest": null,
    "attestation": null
  }
}
```

The future schema and producer must define at least these invariants:

- **Identity:** request repository ID, issue number, workflow run ID and
  attempt bind one record to one invocation. Record the canonical source
  repository ID and name, the original requested `uses`, the resolved full
  immutable commit SHA, and how the requested ref or subpath was resolved.
  Ref resolution failure is unavailable, never an implicit default branch.
- **Derivation:** snapshot repository ID, full commit SHA and an independently
  verifiable derivation bind the scanned tree to the source commit. Enumerate
  every excluded or added/modified path with its reason and enough tree/blob
  identity to verify the transformation. An unknown exclusion list is `null`;
  an empty array asserts that the comparison was completed and found none.
  Workflow injection is a change, not an upstream file. A snapshot SHA is not
  the source SHA, and its scan coverage is not coverage of excluded content.
- **Scanner evidence:** each configured scanner has an explicit applicability
  (`applicable`, `not-applicable`, or `unknown`) and outcome (`success`,
  `partial`, `failure`, `unavailable`, or `not-run`), with reasons for
  non-applicability and failed or unavailable results. Record the exact
  subject and immutable SHA or digest, scanner configuration and version,
  run ID and attempt where available, and links or digests to the raw results.
  Record detected, selected, unsupported, successful and failed CodeQL
  languages separately, with matching per-language analysis IDs and SHAs.
  Trivy must identify the actual image digest and its relationship to the
  requested source; a mutable image tag alone is insufficient. Dependabot
  observations must retain collection time and readiness uncertainty; no
  observed alerts is not proof of a completed or clean scan.
- **Provenance:** only a trusted request-repository workflow at an accepted
  immutable workflow revision may assemble the record from verified outputs.
  A future consumer must verify the record's authenticated provenance,
  request/run/attempt, digest, workflow identity and all referenced subjects,
  not merely its JSON shape, artifact name, or issue comment. Define a
  non-self-referential digest over canonical record bytes or a separate
  manifest and authenticate it using a configured, independently verifiable
  attestation mechanism. An unverified, missing, expired, replaced, or
  mismatched artifact is unavailable. Establish access controls, retention,
  retrieval, and rerun behavior before the gate depends on this storage.
- **Incomplete runs:** capture failures and skipped or cancelled jobs without
  inventing SHA, coverage, run IDs, counts, or success. If an authoritative
  final record cannot be emitted, its absence is itself unavailable. Partial
  reruns must not mix observations from different attempts; require a fresh
  complete run or explicitly prove each reused input belongs to the same
  immutable subject and attempt.

## Integration and policy decisions still required

1. Design and implement an isolated production scanning path with a trusted
   source resolver, verified snapshot transformation and per-scanner subject
   binding. Do not execute candidate workflows or Docker builds alongside
   privileged credentials. Specify runner and network isolation, credentials,
   cleanup and failure reporting before any separately authorized live trial.
2. Select the trusted evidence store, authentication/attestation and retention
   model. A JSON document or workflow artifact alone does not prove who
   produced it or that its claims are correct. Specify recovery and concurrent
   request/rerun handling; validate with mocked failure cases first.
3. Decide required scanners, applicability, acceptable unavailable/partial
   results, Dependabot's asynchronous readiness and any exceptions. A human
   must review excluded or modified content and all other coverage gaps; the
   record itself does not make an approval decision.
4. Build a separate human signoff gate that independently verifies trusted
   evidence and pins the approved upstream SHA to the production fork
   operation. Prevent or detect movement of source and destination refs
   between approval and publication. Current final signoff does **not** consume
   an approved SHA or enforce that consumers use one; protecting approved refs
   and requiring consumers to pin full SHAs remain separate controls.

The [internal marketplace blog](https://github.com/rajbos/rajbos.github.io/blob/main/_posts/2021-10-14-GitHub-Actions-Internal-Marketplace.md)
already describes SHA-pinned review and distinguishes its intended process
from the example. When these features exist, update its example-project status
to describe the actual scan evidence and fork gate, test-only snapshots, human
review of exclusions and the absence of consumer SHA enforcement. Do not
describe this proposal or PR #69 as deployed production approval.
