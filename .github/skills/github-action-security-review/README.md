# Manual action security review

This skill supports a deliberately requested, static review by a human reviewer;
it does not run as part of this repository's request workflow. To use it, provide
an authorized local snapshot and explicitly ask your agent to use
`github-action-security-review`, identifying the repository, exact commit and
review scope. Treat the candidate and issue text as untrusted. Do not execute
candidate code or grant additional credentials; the skill's safety boundaries
apply. The report informs human review and signoff; it does not replace scanners
or establish that an action is safe or approved.

## Provenance

Vendored from [devops-actions/alternative-github-actions-marketplace at
`063f116ce826362d1bd39c2a4277b9c54b7da3ef`](https://github.com/devops-actions/alternative-github-actions-marketplace/tree/063f116ce826362d1bd39c2a4277b9c54b7da3ef/.github/skills/github-action-security-review).
The upstream work is dedicated under [CC0 1.0 Universal](LICENSE). The report
is unchanged; the skill description and this usage link were adapted to make
deliberate manual invocation explicit, and the Docker documentation link was
updated. Review upstream changes before updating this pinned copy.
