import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureExcludeEntries, resolveGitExcludeFile } from '../lib/project.mjs';

const CLI = path.resolve(fileURLToPath(import.meta.url), '..', '..', 'cli.mjs');

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  }).trim();
}

function write(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

describe('--exclude (Posture 3 .git/info/exclude)', () => {
  let cwd;
  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'waffle-exclude-'));
    git(cwd, 'init', '-q', '-b', 'main');
    write(cwd, 'README.md', '# demo\n');
    git(cwd, 'add', 'README.md');
    git(cwd, 'commit', '-qm', 'init');
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  test('ensureExcludeEntries writes to shared .git/info/exclude from a linked worktree without touching .gitignore', () => {
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'waffle-exclude-wt-'));
    try {
      git(cwd, 'worktree', 'add', '-qb', 'feat', wt);
      const excludePath = resolveGitExcludeFile(wt);
      assert.ok(excludePath && excludePath.endsWith(path.join('.git', 'info', 'exclude')));
      const first = ensureExcludeEntries(wt, ['.waffle/', '.claude/skills/foo/SKILL.md']);
      assert.deepEqual(first.added, ['.waffle/', '.claude/skills/foo/SKILL.md']);
      const again = ensureExcludeEntries(wt, ['.waffle/', '.claude/skills/foo/SKILL.md']);
      assert.deepEqual(again.added, []);
      assert.equal(fs.existsSync(path.join(wt, '.gitignore')), false);
      assert.equal(fs.existsSync(path.join(cwd, '.gitignore')), false);
    } finally {
      fs.rmSync(wt, { recursive: true, force: true });
    }
  });

  test('setup --exclude hides .waffle/ in .git/info/exclude and leaves git status clean', () => {
    const res = spawnSync(process.execPath, [CLI, 'setup', '--exclude', '--cwd', cwd], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stderr, /\.git\/info\/exclude: added/);
    assert.equal(fs.existsSync(path.join(cwd, '.gitignore')), false);
    assert.equal(git(cwd, 'status', '--porcelain'), '');
  });

  test('render --exclude hides .waffle/ and untracked rendered files, skips tracked ones, and is idempotent', () => {
    write(
      cwd,
      '.waffle/waffle.yaml',
      'targets: [claude]\nstacks: []\ninclude: [skills/git-workflow]\nconfig:\n  project:\n    name: demo\n  git:\n    botName: Bot\n    botEmail: bot@example.com\n',
    );
    const first = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], {
      encoding: 'utf8',
    });
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /\.git\/info\/exclude: added/);
    assert.equal(fs.existsSync(path.join(cwd, '.gitignore')), false);
    assert.equal(git(cwd, 'status', '--porcelain'), '');

    const excludeText = fs.readFileSync(resolveGitExcludeFile(cwd), 'utf8');
    assert.match(excludeText, /^\.waffle\/$/m);
    assert.match(excludeText, /^\.claude\/skills\/git-workflow\/SKILL\.md$/m);

    const second = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], {
      encoding: 'utf8',
    });
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /already lists the Posture 3 entries/);
  });

  test('--exclude fails cleanly outside a Git repository', () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'waffle-nogit-'));
    try {
      const res = spawnSync(process.execPath, [CLI, 'setup', '--exclude', '--cwd', plain], { encoding: 'utf8' });
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /--exclude requires a Git repository/);
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  });
});
