'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const findAction = require('../../../../src/find-action-from-issue.js');

async function checkIssue(body) {
  const outputs = {};
  const failures = [];
  const github = {
    rest: {
      repos: {
        async get(request) {
          assert.deepEqual(request, { owner: 'fixture-owner', repo: 'local-action' });
          return { data: { full_name: 'fixture-owner/local-action' } };
        },
      },
      issues: {
        async get(request) {
          assert.deepEqual(request, { owner: 'request-owner', repo: 'requests', issue_number: 1 });
          return { data: { body } };
        },
      },
    },
  };
  const core = {
    setOutput(name, value) { outputs[name] = String(value); },
    setFailed(message) { failures.push(message); },
  };
  const originalLog = console.log;
  console.log = () => {};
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
    assert.deepEqual(valid.outputs, {
      request_owner: 'request-owner',
      request_repo: 'requests',
      request_issue: '1',
      action: 'fixture-owner/local-action',
      owner: 'fixture-owner',
      name: 'local-action',
      fork_name: 'fixture-owner__local-action',
    });

    const missing = await checkIssue('### Action name\n\nNo action supplied');
    assert.equal(missing.result.result, 1);
    assert.deepEqual(missing.failures, ['Action to use not found']);
    assert.deepEqual(missing.outputs, {
      request_owner: 'request-owner',
      request_repo: 'requests',
      request_issue: '1',
    });

    const shellPath = path.resolve(__dirname, '../../../../src/security-scan.sh');
    const shellOutputPath = path.join(fixture, 'shell-output');
    const missingConfigPath = path.join(fixture, 'missing-config-output');
    const configuredOutputPath = path.join(fixture, 'configured-output');
    const shellEnvironment = { ...process.env, GITHUB_OUTPUT: shellOutputPath };
    execFileSync('bash', [
      '-c',
      'source "$1"; write_output languages "$TRIAL_LANGUAGES"; write_output collision "$TRIAL_COLLISION"',
      'bash',
      shellPath,
    ], {
      env: {
        ...shellEnvironment,
        TRIAL_LANGUAGES: '{\n  "JavaScript": 100\n}',
        TRIAL_COLLISION: 'before\ngh-actions-output\nafter',
      },
    });
    const shellOutputs = fs.readFileSync(shellOutputPath, 'utf8');
    assert.equal(
      shellOutputs,
      'languages<<gh-actions-output\n{\n  "JavaScript": 100\n}\ngh-actions-output\ncollision<<gh-actions-output_\nbefore\ngh-actions-output\nafter\ngh-actions-output_\n',
    );

    execFileSync('bash', [
      '-c',
      'source "$1"; github_folder_checks',
      'bash',
      shellPath,
    ], {
      cwd: fixture,
      env: { ...process.env, GITHUB_OUTPUT: missingConfigPath },
    });
    assert.equal(
      fs.readFileSync(missingConfigPath, 'utf8'),
      [
        'has_github_folder=false',
        'has_workflows_folder=false',
        'has_dependabot_configuration=false',
        'has_codeql_init=false',
        'has_codeql_analyze=false',
        '',
      ].join('\n'),
    );

    fs.mkdirSync(path.join(fixture, 'action', '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(fixture, 'action', '.github', 'dependabot.yml'), 'version: 2\n');
    fs.writeFileSync(
      path.join(fixture, 'action', '.github', 'workflows', 'codeql.yml'),
      [
        'name: CodeQL',
        'jobs:',
        '  scan:',
        '    steps:',
        '      - uses: github/codeql-action/init@v3',
        '      - uses: github/codeql-action/analyze@v3',
        '',
      ].join('\n'),
    );
    execFileSync('bash', [
      '-c',
      'source "$1"; github_folder_checks',
      'bash',
      shellPath,
    ], {
      cwd: fixture,
      env: { ...process.env, GITHUB_OUTPUT: configuredOutputPath },
    });
    assert.equal(
      fs.readFileSync(configuredOutputPath, 'utf8'),
      [
        'has_github_folder=true',
        'has_dependabot_configuration=true',
        'has_workflows_folder=true',
        'workflow_with_codeql_init=action/.github/workflows/codeql.yml',
        'has_codeql_init=true',
        'workflow_with_codeql_analyze=action/.github/workflows/codeql.yml',
        'has_codeql_analyze=true',
        '',
      ].join('\n'),
    );

    console.log('Local request parser and output smoke trial passed (2 parser cases; GitHub API mocked).');
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
