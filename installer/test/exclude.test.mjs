import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ensureExcludeEntries,
  formatGitExcludePattern,
  resolveGitExcludeFile,
} from '../lib/project.mjs';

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

  test('formatGitExcludePattern anchors at repo root, prefixes subdirs, escapes globs, and rejects unrepresentable names', () => {
    assert.equal(formatGitExcludePattern('docs/[id].md', ''), '/docs/\\[id\\].md');
    assert.equal(formatGitExcludePattern('CONTRIBUTING.md', ''), '/CONTRIBUTING.md');
    assert.equal(formatGitExcludePattern('.waffle/', 'pkg/'), '/pkg/.waffle/');
    assert.equal(formatGitExcludePattern('file with trailing  ', ''), '/file with trailing\\ \\ ');
    assert.throws(() => formatGitExcludePattern('bad\nname.md', ''), /newline or NUL/);
    assert.throws(() => formatGitExcludePattern('../escape', ''), /relative traversal/);
  });

  test('ensureExcludeEntries writes root-anchored rules to shared .git/info/exclude from a linked worktree without touching .gitignore', () => {
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'waffle-exclude-wt-'));
    try {
      git(cwd, 'worktree', 'add', '-qb', 'feat', wt);
      const excludePath = resolveGitExcludeFile(wt);
      assert.ok(excludePath && excludePath.endsWith(path.join('.git', 'info', 'exclude')));
      const first = ensureExcludeEntries(wt, ['.waffle/', '.claude/skills/foo/SKILL.md']);
      assert.deepEqual(first.added, ['/.waffle/', '/.claude/skills/foo/SKILL.md']);
      const again = ensureExcludeEntries(wt, ['.waffle/', '.claude/skills/foo/SKILL.md']);
      assert.deepEqual(again.added, []);
      assert.equal(fs.existsSync(path.join(wt, '.gitignore')), false);
      assert.equal(fs.existsSync(path.join(cwd, '.gitignore')), false);
    } finally {
      fs.rmSync(wt, { recursive: true, force: true });
    }
  });

  test('setup --exclude hides .waffle/ in .git/info/exclude, leaves git status clean, and emits a Posture 3 playbook', () => {
    const res = spawnSync(process.execPath, [CLI, 'setup', '--exclude', '--cwd', cwd], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stderr, /\.git\/info\/exclude: added/);
    assert.match(res.stdout, /Local-only mode \(`--exclude` \/ Posture 3\)/);
    assert.match(res.stdout, /render --exclude/);
    assert.match(res.stdout, /Skip every commit step/);
    assert.equal(fs.existsSync(path.join(cwd, '.gitignore')), false);
    assert.equal(git(cwd, 'status', '--porcelain', '-uall'), '');
  });

  test('render --exclude treats paths as literal repo-root-relative paths (special chars + unrelated siblings)', () => {
    const extStack = fs.mkdtempSync(path.join(os.tmpdir(), 'waffle-ext-stack-'));
    try {
      write(
        extStack,
        'stack.yaml',
        'name: lit-test\ndescription: Literal path test\nfiles:\n  - docs/[id].md\n  - CONTRIBUTING.md\n',
      );
      write(extStack, 'files/docs/[id].md', '# Literal bracket doc\n');
      write(extStack, 'files/CONTRIBUTING.md', '# Root contributing\n');
      write(
        cwd,
        '.waffle/waffle.yaml',
        `targets: [claude]\nstacks:\n  - name: lit-test\n    source: ${extStack}\n`,
      );
      // Unrelated siblings that MUST remain visible to Git.
      write(cwd, 'docs/i.md', 'unrelated sibling\n');
      write(cwd, 'sub/CONTRIBUTING.md', 'nested sibling\n');

      const res = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], {
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, res.stdout + res.stderr);

      const status = git(cwd, 'status', '--porcelain', '-uall');
      assert.match(status, /^\?\? docs\/i\.md$/m, status);
      assert.match(status, /^\?\? sub\/CONTRIBUTING\.md$/m, status);
      assert.doesNotMatch(status, /\[id\]\.md/, status);
      assert.doesNotMatch(status, /^\?\? CONTRIBUTING\.md$/m, status);
      assert.doesNotMatch(status, /\.waffle\//, status);
    } finally {
      fs.rmSync(extStack, { recursive: true, force: true });
    }
  });

  test('render --exclude with --cwd in a subdirectory prefixes rules with the repo-relative prefix', () => {
    const pkg = path.join(cwd, 'pkg');
    write(
      pkg,
      '.waffle/waffle.yaml',
      'targets: [claude]\nstacks: []\ninclude: [skills/git-workflow]\nconfig:\n  project:\n    name: demo\n  git:\n    botName: Bot\n    botEmail: bot@example.com\n',
    );
    const res = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', pkg], {
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const excludeText = fs.readFileSync(resolveGitExcludeFile(pkg), 'utf8');
    assert.match(excludeText, /^\/pkg\/\.waffle\/$/m);
    assert.match(excludeText, /^\/pkg\/\.claude\/skills\/git-workflow\/SKILL\.md$/m);
    assert.equal(git(cwd, 'status', '--porcelain', '-uall'), '');
  });

  test('setup --exclude and render --exclude fail when higher-priority .gitignore negations leave files visible', () => {
    write(cwd, '.gitignore', '!/.waffle/\n!/.waffle/**\n!/.claude/skills/**\n');
    git(cwd, 'add', '.gitignore');
    git(cwd, 'commit', '-qm', 'add negations');

    const setupRes = spawnSync(process.execPath, [CLI, 'setup', '--exclude', '--cwd', cwd], { encoding: 'utf8' });
    assert.notEqual(setupRes.status, 0, 'setup --exclude must fail when .waffle/waffle.yaml stays unignored');
    assert.match(setupRes.stderr, /not ignored/);
    assert.match(setupRes.stderr, /\.waffle\/waffle\.yaml/);

    write(
      cwd,
      '.waffle/waffle.yaml',
      'targets: [claude]\nstacks: []\ninclude: [skills/git-workflow]\nconfig:\n  project:\n    name: demo\n  git:\n    botName: Bot\n    botEmail: bot@example.com\n',
    );
    const renderRes = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], {
      encoding: 'utf8',
    });
    assert.notEqual(renderRes.status, 0, 'render --exclude must fail when rendered skills stay unignored');
    assert.match(renderRes.stderr, /not ignored/);
    assert.match(renderRes.stderr, /\.claude\/skills\/git-workflow\/SKILL\.md/);
  });

  test('render --exclude refuses to modify tracked settings or newly hide an existing unignored settings file, but allows an already-private settings file', () => {
    const configWithMod =
      'targets: [claude]\nstacks: []\ninclude: [mods/waffle-view]\nconfig:\n  project:\n    name: demo\n';
    write(cwd, '.waffle/waffle.yaml', configWithMod);

    // 1. Tracked .claude/settings.json -> refused BEFORE writing.
    const originalTracked = '{\n  "permissions": {\n    "allow": ["Bash(npm test)"]\n  }\n}\n';
    write(cwd, '.claude/settings.json', originalTracked);
    git(cwd, 'add', '.claude/settings.json');
    git(cwd, 'commit', '-qm', 'track settings');

    const trackedRes = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], {
      encoding: 'utf8',
    });
    assert.notEqual(trackedRes.status, 0);
    assert.match(trackedRes.stderr, /tracked by Git/);
    assert.equal(fs.readFileSync(path.join(cwd, '.claude/settings.json'), 'utf8'), originalTracked);

    // 2. Untracked, unignored .claude/settings.json -> refused BEFORE writing or hiding.
    git(cwd, 'rm', '-q', '--cached', '.claude/settings.json');
    git(cwd, 'commit', '-qm', 'untrack settings');
    const unignoredRes = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], {
      encoding: 'utf8',
    });
    assert.notEqual(unignoredRes.status, 0);
    assert.match(unignoredRes.stderr, /not ignored/);
    assert.equal(fs.readFileSync(path.join(cwd, '.claude/settings.json'), 'utf8'), originalTracked);
    assert.match(git(cwd, 'status', '--porcelain', '-uall'), /^\?\? \.claude\/settings\.json$/m);

    // 3. Already-excluded (private) .claude/settings.json -> allowed and merged cleanly.
    ensureExcludeEntries(cwd, ['.claude/settings.json']);
    const privateRes = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], {
      encoding: 'utf8',
    });
    assert.equal(privateRes.status, 0, privateRes.stdout + privateRes.stderr);
    const merged = JSON.parse(fs.readFileSync(path.join(cwd, '.claude/settings.json'), 'utf8'));
    assert.deepEqual(merged.permissions.allow, ['Bash(npm test)']);
    assert.equal(merged.enabledPlugins['waffle-view@wafflestack'], true);
    assert.equal(git(cwd, 'status', '--porcelain', '-uall'), '');
  });

  test('render --exclude hides .waffle/ and untracked rendered files and is idempotent', () => {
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
    assert.equal(git(cwd, 'status', '--porcelain', '-uall'), '');

    const excludeText = fs.readFileSync(resolveGitExcludeFile(cwd), 'utf8');
    assert.match(excludeText, /^\/\.waffle\/$/m);
    assert.match(excludeText, /^\/\.claude\/skills\/git-workflow\/SKILL\.md$/m);

    const second = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], {
      encoding: 'utf8',
    });
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /already lists the Posture 3 entries/);
  });

  test('render --exclude refuses before pruning a tracked previously rendered skill or tracked previously managed settings', () => {
    // 1. Render skills/git-workflow, force-track it, then replace selection with mods/waffle-view.
    write(
      cwd,
      '.waffle/waffle.yaml',
      'targets: [claude]\nstacks: []\ninclude: [skills/git-workflow]\nconfig:\n  project:\n    name: demo\n  git:\n    botName: Bot\n    botEmail: bot@example.com\n',
    );
    const r1 = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], { encoding: 'utf8' });
    assert.equal(r1.status, 0, r1.stdout + r1.stderr);
    const skillPath = '.claude/skills/git-workflow/SKILL.md';
    const origSkill = fs.readFileSync(path.join(cwd, skillPath), 'utf8');
    git(cwd, 'add', '-f', skillPath);
    git(cwd, 'commit', '-qm', 'track skill');

    write(cwd, '.waffle/waffle.yaml', 'targets: [claude]\nstacks: []\ninclude: [mods/waffle-view]\nconfig:\n  project:\n    name: demo\n');
    const r2 = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], { encoding: 'utf8' });
    assert.notEqual(r2.status, 0);
    assert.match(r2.stderr, /tracked by Git/);
    assert.equal(fs.readFileSync(path.join(cwd, skillPath), 'utf8'), origSkill);
    assert.equal(git(cwd, 'status', '--porcelain', '-uall'), '');

    // 2. Render mods/waffle-view, track .claude/settings.json, then empty selection -> must NOT prune tracked settings.
    git(cwd, 'rm', '-q', skillPath);
    git(cwd, 'commit', '-qm', 'drop skill');
    fs.rmSync(path.join(cwd, '.waffle/waffle.lock.json'), { force: true });
    const r3 = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], { encoding: 'utf8' });
    assert.equal(r3.status, 0, r3.stdout + r3.stderr);
    const origSettings = fs.readFileSync(path.join(cwd, '.claude/settings.json'), 'utf8');
    git(cwd, 'add', '-f', '.claude/settings.json');
    git(cwd, 'commit', '-qm', 'track settings');

    write(cwd, '.waffle/waffle.yaml', 'targets: [claude]\nstacks: []\ninclude: []\nconfig:\n  project:\n    name: demo\n');
    const r4 = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], { encoding: 'utf8' });
    assert.notEqual(r4.status, 0);
    assert.match(r4.stderr, /tracked by Git/);
    assert.equal(fs.readFileSync(path.join(cwd, '.claude/settings.json'), 'utf8'), origSettings);
    assert.equal(git(cwd, 'status', '--porcelain', '-uall'), '');
  });

  test('install --exclude and render --exclude refuse before modifying a tracked config or tracked lock', () => {
    const origCfg =
      'targets: [claude]\nstacks: []\ninclude: [skills/git-workflow]\nconfig:\n  project:\n    name: demo\n  git:\n    botName: Bot\n    botEmail: bot@example.com\n';
    write(cwd, '.waffle/waffle.yaml', origCfg);
    git(cwd, 'add', '.waffle/waffle.yaml');
    git(cwd, 'commit', '-qm', 'track config');

    const instRes = spawnSync(
      process.execPath,
      [CLI, 'install', '--exclude', '--allow-unreleased', '--cwd', cwd, 'mods/waffle-view'],
      { encoding: 'utf8' },
    );
    assert.notEqual(instRes.status, 0);
    assert.match(instRes.stderr, /tracked by Git/);
    assert.equal(fs.readFileSync(path.join(cwd, '.waffle/waffle.yaml'), 'utf8'), origCfg);
    assert.equal(git(cwd, 'status', '--porcelain', '-uall'), '');

    // Untrack config, render, commit the lock, then change config and run render --exclude -> lock stays unchanged.
    git(cwd, 'rm', '-q', '--cached', '.waffle/waffle.yaml');
    git(cwd, 'commit', '-qm', 'untrack config');
    const r1 = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], { encoding: 'utf8' });
    assert.equal(r1.status, 0, r1.stdout + r1.stderr);
    const origLock = fs.readFileSync(path.join(cwd, '.waffle/waffle.lock.json'), 'utf8');
    git(cwd, 'add', '-f', '.waffle/waffle.lock.json');
    git(cwd, 'commit', '-qm', 'track lock');

    write(cwd, '.waffle/waffle.yaml', 'targets: [claude]\nstacks: []\ninclude: []\nconfig:\n  project:\n    name: demo\n');
    const r2 = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], { encoding: 'utf8' });
    assert.notEqual(r2.status, 0);
    assert.match(r2.stderr, /waffle\.lock\.json is tracked by Git/);
    assert.equal(fs.readFileSync(path.join(cwd, '.waffle/waffle.lock.json'), 'utf8'), origLock);
    assert.equal(git(cwd, 'status', '--porcelain', '-uall'), '');
  });

  test('--exclude refuses before migrating tracked legacy config or legacy extensions', () => {
    const legacyCfg =
      'targets: [claude]\nstacks: []\ninclude: [skills/git-workflow]\nconfig:\n  project:\n    name: demo\n  git:\n    botName: Bot\n    botEmail: bot@example.com\n';
    write(cwd, '.waffle.yaml', legacyCfg);
    git(cwd, 'add', '.waffle.yaml');
    git(cwd, 'commit', '-qm', 'track legacy root config');

    const r1 = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], {
      encoding: 'utf8',
    });
    assert.notEqual(r1.status, 0);
    assert.match(r1.stderr, /\.waffle\.yaml is tracked by Git/);
    assert.equal(fs.existsSync(path.join(cwd, '.waffle.yaml')), true);
    assert.equal(fs.existsSync(path.join(cwd, '.waffle/waffle.yaml')), false);
    assert.equal(git(cwd, 'status', '--porcelain', '-uall'), '');

    const i1 = spawnSync(
      process.execPath,
      [CLI, 'install', '--exclude', '--allow-unreleased', '--cwd', cwd, 'mods/waffle-view'],
      { encoding: 'utf8' },
    );
    assert.notEqual(i1.status, 0);
    assert.match(i1.stderr, /\.waffle\.yaml is tracked by Git/);
    assert.equal(fs.readFileSync(path.join(cwd, '.waffle.yaml'), 'utf8'), legacyCfg);
    assert.equal(git(cwd, 'status', '--porcelain', '-uall'), '');

    // Untrack .waffle.yaml and test tracked legacy .wafflestack/extensions descendant.
    git(cwd, 'rm', '-q', '.waffle.yaml');
    write(cwd, '.wafflestack/extensions/skills/custom/SKILL.md', '# custom\n');
    git(cwd, 'add', '.wafflestack/extensions/skills/custom/SKILL.md');
    git(cwd, 'commit', '-qm', 'track legacy extensions');
    write(cwd, '.waffle/waffle.yaml', legacyCfg);

    const r2 = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], {
      encoding: 'utf8',
    });
    assert.notEqual(r2.status, 0);
    assert.match(r2.stderr, /\.wafflestack\/extensions\/skills\/custom\/SKILL\.md is tracked by Git/);
    assert.equal(fs.existsSync(path.join(cwd, '.wafflestack/extensions/skills/custom/SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(cwd, '.waffle/extensions')), false);
  });

  test('setup --exclude and render --exclude fail when existing .waffle/waffle.local.yaml is tracked or unignored by .gitignore', () => {
    const secretMarker = 'PRIVATE_OVERLAY_DO_NOT_LEAK_TOKEN';
    write(cwd, '.waffle/waffle.local.yaml', `config:\n  project:\n    name: ${secretMarker}\n`);
    write(cwd, '.gitignore', '!/.waffle/\n/.waffle/*\n!/.waffle/waffle.local.yaml\n');
    git(cwd, 'add', '.gitignore');
    git(cwd, 'commit', '-qm', 'unignore local overlay');

    const setupRes = spawnSync(process.execPath, [CLI, 'setup', '--exclude', '--cwd', cwd], { encoding: 'utf8' });
    assert.notEqual(setupRes.status, 0, 'setup --exclude must fail when waffle.local.yaml stays unignored');
    assert.match(setupRes.stderr, /not ignored/);
    assert.match(setupRes.stderr, /\.waffle\/waffle\.local\.yaml/);
    assert.doesNotMatch(setupRes.stdout + setupRes.stderr, new RegExp(secretMarker));

    write(
      cwd,
      '.waffle/waffle.yaml',
      'targets: [claude]\nstacks: []\ninclude: [skills/git-workflow]\nconfig:\n  project:\n    name: demo\n  git:\n    botName: Bot\n    botEmail: bot@example.com\n',
    );
    const renderRes = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], {
      encoding: 'utf8',
    });
    assert.notEqual(renderRes.status, 0, 'render --exclude must fail when waffle.local.yaml stays unignored');
    assert.match(renderRes.stderr, /not ignored/);
    assert.match(renderRes.stderr, /\.waffle\/waffle\.local\.yaml/);
    assert.doesNotMatch(renderRes.stdout + renderRes.stderr, new RegExp(secretMarker));

    // Tracked .waffle/waffle.local.yaml must also be refused before writing.
    git(cwd, 'add', '-f', '.waffle/waffle.local.yaml');
    git(cwd, 'commit', '-qm', 'track local overlay');
    const trackedRes = spawnSync(process.execPath, [CLI, 'render', '--exclude', '--allow-unreleased', '--cwd', cwd], {
      encoding: 'utf8',
    });
    assert.notEqual(trackedRes.status, 0);
    assert.match(trackedRes.stderr, /\.waffle\/waffle\.local\.yaml is tracked by Git/);
    assert.doesNotMatch(trackedRes.stdout + trackedRes.stderr, new RegExp(secretMarker));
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
