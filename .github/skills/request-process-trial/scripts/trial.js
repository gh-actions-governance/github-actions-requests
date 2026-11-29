'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const findAction = require('../../../../src/find-action-from-issue.js');

async function checkIssue(body) {
  const outputs = [];
  const failures = [];
  const github = {
    rest: {
      issues: {
        async get(request) {
          assert.deepEqual(request, { owner: 'request-owner', repo: 'requests', issue_number: 1 });
          return { data: { body } };
        },
      },
    },
  };
  const core = { setFailed(message) { failures.push(message); } };
  const originalLog = console.log;
  console.log = (...args) => outputs.push(args.join(' '));
  try {
    const result = await findAction({ github, core, owner: 'request-owner', repo: 'requests', issue_number: 1 });
    return { result, failures, outputs };
  } finally {
    console.log = originalLog;
  }
}

async function main() {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'actions-request-trial-'));
  try {
    execFileSync('git', ['init', '--quiet', fixture], { stdio: 'pipe' });
    fs.writeFileSync(path.join(fixture, 'action.yml'), 'name: Local fixture\nruns:\n  using: composite\n  steps: []\n');
    assert.ok(fs.existsSync(path.join(fixture, '.git')));

    const valid = await checkIssue('### Action name\n\nuses: fixture-owner/local-action\n\n### Reasons\n\nLocal trial');
    assert.deepEqual(valid.result, { result: 0, action: 'fixture-owner/local-action' });
    assert.deepEqual(valid.failures, []);
    assert.ok(valid.outputs.includes('::set-output name=owner::fixture-owner'));
    assert.ok(valid.outputs.includes('::set-output name=name::local-action'));

    const missing = await checkIssue('### Action name\n\nNo action supplied');
    assert.equal(missing.result.result, 1);
    assert.deepEqual(missing.failures, ['Action to use not found']);
    console.log('Local request parser smoke trial passed (2 cases; GitHub API mocked).');
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
