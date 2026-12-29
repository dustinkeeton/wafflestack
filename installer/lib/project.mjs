// @ts-check
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import YAML from 'yaml';
import { readYaml, deepMerge, exists, lookupPath } from './util.mjs';
import { normalizeModelInvocation } from './model-invocation.mjs';
import { parseFlagPlaceholder } from './template.mjs';

/** @import { Toolkit, Stack } from './toolkit.mjs' */

/**
 * @typedef {'claude' | 'codex' | 'agents-dir'} Target an enabled output harness
 *
 * @typedef {object} ExternalStackEntry a `{ name, source, ref }` entry from `stacks:` (#88)
 * @property {string} name the stack name, unique across ALL sources
 * @property {string} source a git URL or a local filesystem path
 * @property {'git' | 'path'} sourceType classified by `classifyStackSource`
 * @property {string | null} ref pinned tag/branch/commit; always null for a local path
 * @property {string} [acknowledgedChecks] digest of the `prerequisites[].check` list the consumer acknowledged (#458); absent when unset
 *
 * @typedef {object} ProjectConfig the loaded `.waffle/waffle.yaml` (+ local overlay)
 * @property {Target[]} targets
 * @property {string[]} stacks built-in stack names
 * @property {ExternalStackEntry[]} externalStacks
 * @property {string[]} include item refs to install with their dependency closure
 * @property {Record<string, any>} values the `config:` block — parsed YAML, so `any`-valued
 * @property {string[]} eject item refs released to project ownership
 * @property {import('./model-invocation.mjs').ModelInvocationOverride} modelInvocation the `skills.modelInvocation` block (#476)
 *
 * @typedef {object} ResolvedDotPath
 * @property {string} file absolute path to read (the CURRENT name when nothing exists)
 * @property {boolean} legacy true when a fallback (older layout) was found
 * @property {string | null} note a one-line deprecation message to surface, else null
 */

// Canonical consumer paths — everything wafflestack keeps in a consumer repo lives inside
// the one `.waffle/` directory (config, local overlay, lock, extensions) as of 0.8.0 (#43).
export const CONFIG_FILE = '.waffle/waffle.yaml';
export const LOCAL_CONFIG_FILE = '.waffle/waffle.local.yaml';
export const LOCK_FILE = '.waffle/waffle.lock.json';
// The gitignored twin of the lock (#317): the frozen-image bookkeeping for the EFFECTIVE render
// (canonical + local overlay) actually on disk — which files this machine wrote and their hashes —
// since `LOCK_FILE` records the shared CANONICAL render. Written only when the overlay moves a byte,
// removed when it stops; account-specific, so never committed (`recommendedGitignoreEntries` offers it).
export const LOCAL_LOCK_FILE = '.waffle/waffle.local.lock.json';
/** Where render emits the per-agent avatar SVGs (#157); waffledocs builds its `rel`s from it. */
export const AVATARS_DIR = '.waffle/avatars';
/**
 * The `.gitignore` entries knowable before any stack is chosen (#528): the local overlay, its local
 * lock, and the avatar SVGs (regenerated every render — reading material, not agent behavior).
 */
export const BASELINE_GITIGNORE_ENTRIES = Object.freeze([LOCAL_CONFIG_FILE, LOCAL_LOCK_FILE, `${AVATARS_DIR}/`]);
export const EXTENSIONS_DIR = path.join('.waffle', 'extensions');

// Legacy (0.6.0–0.7.x) repo-root dot-paths (#17), moved into `.waffle/` by 0.8.0 (#43); still read
// as a fallback, migrated forward by a plain `render`/`upgrade`.
export const LEGACY_ROOT_CONFIG_FILE = '.waffle.yaml';
export const LEGACY_ROOT_LOCAL_CONFIG_FILE = '.waffle.local.yaml';
export const LEGACY_ROOT_LOCK_FILE = '.waffle.lock.json';

// Legacy (pre-0.6.0) consumer dot-paths, read as a last fallback; `migrateLegacyDotfiles` chains
// them through the 0.6.0 rename (#17) all the way into `.waffle/` in one pass.
export const LEGACY_CONFIG_FILE = '.wafflestack.yaml';
export const LEGACY_LOCAL_CONFIG_FILE = '.wafflestack.local.yaml';
export const LEGACY_LOCK_FILE = '.wafflestack.lock.json';
export const LEGACY_EXTENSIONS_DIR = path.join('.wafflestack', 'extensions');

/** @type {Target[]} */
export const VALID_TARGETS = ['claude', 'codex', 'agents-dir'];

/**
 * Resolve a consumer dot-path under `cwd`, preferring the current `.waffle/` name but falling back
 * through `legacyNames` (newest first). Returns `{ file, legacy, note }` — `file` is the current name
 * when nothing exists (so "not found" errors name it), `note` a deprecation message to surface.
 *
 * @param {string} cwd
 * @param {string} currentName
 * @param {string[]} legacyNames ordered newest generation first
 * @returns {ResolvedDotPath}
 */
function resolveDotPath(cwd, currentName, legacyNames) {
  const current = path.join(cwd, currentName);
  if (exists(current)) return { file: current, legacy: false, note: null };
  for (const legacyName of legacyNames) {
    const legacy = path.join(cwd, legacyName);
    if (exists(legacy)) {
      return {
        file: legacy,
        legacy: true,
        note: `legacy ${legacyName} is deprecated — run \`wafflestack render\` (or \`upgrade\`) to move it to ${currentName}`,
      };
    }
  }
  return { file: current, legacy: false, note: null };
}

/** @type {(cwd: string) => ResolvedDotPath} */
export const resolveConfigFile = (cwd) =>
  resolveDotPath(cwd, CONFIG_FILE, [LEGACY_ROOT_CONFIG_FILE, LEGACY_CONFIG_FILE]);
/** @type {(cwd: string) => ResolvedDotPath} */
export const resolveLocalConfigFile = (cwd) =>
  resolveDotPath(cwd, LOCAL_CONFIG_FILE, [LEGACY_ROOT_LOCAL_CONFIG_FILE, LEGACY_LOCAL_CONFIG_FILE]);
/** @type {(cwd: string) => ResolvedDotPath} */
export const resolveLockFile = (cwd) =>
  resolveDotPath(cwd, LOCK_FILE, [LEGACY_ROOT_LOCK_FILE, LEGACY_LOCK_FILE]);
/**
 * The local lock (#317) has no legacy generations — it was born inside `.waffle/` — so it needs
 * no fallback chain, just its absolute path.
 *
 * @param {string} cwd
 * @returns {string}
 */
export const localLockPath = (cwd) => path.join(cwd, LOCAL_LOCK_FILE);

/**
 * Move any legacy consumer dot-paths under `cwd` to their current `.waffle/` locations, in place.
 * Idempotent, oldest-generation-first so a pre-0.6.0 repo chains all the way into `.waffle/` in one
 * pass. Shared by the 0.6.0/0.8.0 migrations and the top of every `render`.
 *
 * @param {string} cwd
 * @returns {{ from: string, to: string }[]} the renames performed (for reporting)
 */
export function migrateLegacyDotfiles(cwd) {
  /** @type {{ from: string, to: string }[]} */
  const renamed = [];
  const pairs = [
    // pre-0.6.0 `.wafflestack.*` → 0.6.0-era root `.waffle.*` (#17) …
    [LEGACY_CONFIG_FILE, LEGACY_ROOT_CONFIG_FILE],
    [LEGACY_LOCAL_CONFIG_FILE, LEGACY_ROOT_LOCAL_CONFIG_FILE],
    [LEGACY_LOCK_FILE, LEGACY_ROOT_LOCK_FILE],
    [LEGACY_EXTENSIONS_DIR, EXTENSIONS_DIR],
    // … then root `.waffle.*` → inside the `.waffle/` directory (#43); mkdir is recursive-safe.
    [LEGACY_ROOT_CONFIG_FILE, CONFIG_FILE],
    [LEGACY_ROOT_LOCAL_CONFIG_FILE, LOCAL_CONFIG_FILE],
    [LEGACY_ROOT_LOCK_FILE, LOCK_FILE],
  ];
  for (const [from, to] of pairs) {
    const fromPath = path.join(cwd, from);
    const toPath = path.join(cwd, to);
    if (exists(fromPath) && !exists(toPath)) {
      fs.mkdirSync(path.dirname(toPath), { recursive: true });
      fs.renameSync(fromPath, toPath);
      renamed.push({ from, to });
    }
  }
  // The legacy `.wafflestack/` dir only ever held `extensions/`; drop it once emptied.
  const legacyDir = path.join(cwd, '.wafflestack');
  if (exists(legacyDir)) {
    try {
      if (fs.readdirSync(legacyDir).length === 0) fs.rmdirSync(legacyDir);
    } catch { /* non-empty or racing — leave it in place */ }
  }
  return renamed;
}

/**
 * Which legacy paths a repo's `.gitignore` still lists (stale root `.waffle.*` and pre-0.6.0
 * `.wafflestack.*` lines). The CLI never edits `.gitignore` unasked, so this just reminds; self-
 * clearing once the stale lines are gone.
 *
 * @param {string} cwd
 * @returns {string[]}
 */
export function staleGitignoreEntries(cwd) {
  const gi = path.join(cwd, '.gitignore');
  if (!exists(gi)) return [];
  const text = fs.readFileSync(gi, 'utf8');
  return [
    LEGACY_ROOT_LOCAL_CONFIG_FILE,
    LEGACY_ROOT_LOCK_FILE,
    LEGACY_LOCAL_CONFIG_FILE,
    LEGACY_LOCK_FILE,
  ].filter((name) => text.includes(name));
}

/**
 * Is `entry` named anywhere in the repo's `.gitignore`? A deliberately literal basename-substring
 * test (no glob semantics), which is the safe direction for its only caller: `render` reminding a
 * repo to ignore the local lock it wrote (#317). A warning, never a gate.
 *
 * @param {string} cwd
 * @param {string} entry a `.gitignore`-able repo-relative path
 * @returns {boolean}
 */
export function gitignoreMentions(cwd, entry) {
  const gi = path.join(cwd, '.gitignore');
  if (!exists(gi)) return false;
  return fs.readFileSync(gi, 'utf8').includes(path.basename(entry));
}

/**
 * Ask git which of `paths` are ignored and which are tracked — honours every exclude source.
 * `null` when `cwd` is not a git work tree or git is unavailable.
 *
 * @param {string} cwd
 * @param {string[]} paths repo-relative
 * @param {(args: string[], input?: string) => { status: number|null, stdout: string, error?: Error }} [runGit]
 * @returns {{ ignored: Set<string>, tracked: Set<string>, beyondSymlink: Set<string> } | null}
 */
export function gitIgnoreStatus(cwd, paths, runGit = defaultRunGit(cwd)) {
  // git cannot commit these, and one in a `check-ignore` batch fails the whole batch (exit 128).
  const beyondSymlink = new Set(paths.filter((p) => hasSymlinkedParent(cwd, p)));
  const queried = paths.filter((p) => !beyondSymlink.has(p));
  if (!queried.length) return { ignored: new Set(), tracked: new Set(), beyondSymlink };
  const check = runGit(['check-ignore', '--stdin', '-z'], queried.join('\0'));
  if (check.error || (check.status !== 0 && check.status !== 1)) return null;
  const listed = runGit(['ls-files', '-z', '--', ...queried]);
  if (listed.error || listed.status !== 0) return null;
  const split = (/** @type {string} */ out) => new Set(out.split('\0').filter(Boolean));
  return { ignored: split(check.stdout), tracked: split(listed.stdout), beyondSymlink };
}

/** @param {string} cwd @param {string} rel */
function hasSymlinkedParent(cwd, rel) {
  const parts = rel.split('/').slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    try {
      if (fs.lstatSync(path.join(cwd, ...parts.slice(0, i))).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** @param {string} cwd */
function defaultRunGit(cwd) {
  return (/** @type {string[]} */ args, /** @type {string|undefined} */ input) => {
    const res = spawnSync('git', ['-C', cwd, ...args], { input, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'ignore'] });
    return { status: res.status, stdout: res.stdout ?? '', error: res.error };
  };
}

// Marker prefixing wafflestack's own appended block, so a human scanning `.gitignore` can see
// where the offered entries came from. Written once; a later run appends more lines below it.
export const GITIGNORE_MARKER = '# wafflestack';

/**
 * Idempotently append entries under `GITIGNORE_MARKER` into an ignore file (`.gitignore` or
 * `.git/info/exclude`). Append-only and non-destructive; creates parent directory and file if absent.
 *
 * @param {string} filePath
 * @param {Iterable<string>} entries
 * @returns {string[]} the entries actually added
 */
function ensureIgnoreEntriesInFile(filePath, entries) {
  const existing = exists(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  const present = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  /** @type {string[]} */
  const toAdd = [];
  for (const raw of entries) {
    const entry = String(raw).trim();
    if (entry && !present.has(entry)) {
      present.add(entry); // also dedupes repeats within `entries`
      toAdd.push(entry);
    }
  }
  if (!toAdd.length) return [];

  const block = toAdd.map((e) => `${e}\n`).join('');
  let out;
  if (!existing) {
    out = `${GITIGNORE_MARKER}\n${block}`;
  } else {
    const base = existing.endsWith('\n') ? existing : `${existing}\n`;
    // Blank line + marker before the first wafflestack block; later runs append under it.
    const header = existing.includes(GITIGNORE_MARKER) ? '' : `\n${GITIGNORE_MARKER}\n`;
    out = `${base}${header}${block}`;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, out);
  return toAdd;
}

/**
 * Idempotently append consumer-approved `.gitignore` entries — the one place the CLI writes
 * `.gitignore`, refining "never edits it" to "never edits it *unasked*". Append-only and non-
 * destructive (existing content verbatim, marker written once); creates the file when absent.
 *
 * @param {string} cwd
 * @param {Iterable<string>} entries
 * @returns {string[]} the entries actually added
 */
export function ensureGitignoreEntries(cwd, entries) {
  return ensureIgnoreEntriesInFile(path.join(cwd, '.gitignore'), entries);
}

/**
 * Resolve the repository's shared `.git/info/exclude` path (works from the main checkout and from
 * linked worktrees), or `null` when `cwd` is not inside a Git repository.
 *
 * @param {string} cwd
 * @param {(args: string[], input?: string) => { status: number|null, stdout: string, error?: Error }} [runGit]
 * @returns {string | null}
 */
export function resolveGitExcludeFile(cwd, runGit = defaultRunGit(cwd)) {
  const res = runGit(['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude']);
  if (res.error || res.status !== 0) return null;
  const resolved = res.stdout.trim();
  return resolved || null;
}

/**
 * Resolve the project's POSIX relative prefix from the Git top-level (`""` at root, `"pkg/"` in a
 * subdirectory), or `null` when `cwd` is not inside a Git work tree.
 *
 * @param {string} cwd
 * @param {(args: string[], input?: string) => { status: number|null, stdout: string, error?: Error }} [runGit]
 * @returns {string | null}
 */
export function resolveGitPrefix(cwd, runGit = defaultRunGit(cwd)) {
  const res = runGit(['rev-parse', '--show-prefix']);
  if (res.error || res.status !== 0) return null;
  const raw = res.stdout.replace(/\r?\n$/, '').replace(/\\/g, '/');
  if (!raw) return '';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

/**
 * Format a project-relative path as a literal, repository-root-anchored `.git/info/exclude` pattern.
 * Prefixes with `gitPrefix`, anchors with leading `/`, escapes Git pattern metacharacters, and
 * rejects paths that cannot be represented in an exclude file.
 *
 * @param {string} entry project-relative path (trailing `/` marks a directory rule)
 * @param {string} [gitPrefix=''] Git `--show-prefix` value (`""` or `"sub/"`)
 * @returns {string}
 */
export function formatGitExcludePattern(entry, gitPrefix = '') {
  const raw = String(entry);
  if (/[\r\n\0]/.test(raw)) {
    throw new Error(`cannot represent path with newline or NUL in .git/info/exclude: ${JSON.stringify(raw)}`);
  }
  const normalized = raw.replace(/\\/g, '/');
  const isDir = normalized.endsWith('/');
  let rel = normalized.replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '');
  if (!rel) {
    throw new Error(`cannot represent empty path in .git/info/exclude: ${JSON.stringify(raw)}`);
  }
  const segments = rel.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new Error(`cannot represent relative traversal path in .git/info/exclude: ${JSON.stringify(raw)}`);
  }
  const cleanPrefix = String(gitPrefix).replace(/\\/g, '/').replace(/^\/+/, '');
  const full = cleanPrefix ? `${cleanPrefix.replace(/\/+$/, '')}/${rel}` : rel;
  // Escape Git ignore metacharacters so literal brackets/wildcards match only this exact path.
  const escaped = full
    .replace(/[\\*?[\]]/g, '\\$&')
    .replace(/ +$/, (spaces) => spaces.replace(/ /g, '\\ '));
  return `/${escaped}${isDir ? '/' : ''}`;
}

/**
 * Idempotently append consumer-approved Posture 3 entries to `.git/info/exclude` (local to this
 * clone, shared across its linked worktrees, never committed or pushed). Every entry is formatted
 * as a literal, repository-root-anchored pattern prefixed with Git's `--show-prefix`.
 *
 * @param {string} cwd
 * @param {Iterable<string>} entries
 * @param {(args: string[], input?: string) => { status: number|null, stdout: string, error?: Error }} [runGit]
 * @returns {{ file: string, added: string[] }}
 */
export function ensureExcludeEntries(cwd, entries, runGit = defaultRunGit(cwd)) {
  const file = resolveGitExcludeFile(cwd, runGit);
  const prefix = resolveGitPrefix(cwd, runGit);
  if (!file || prefix === null) {
    throw new Error('--exclude requires a Git repository (could not locate .git/info/exclude)');
  }
  const patterns = [...entries].map((e) => formatGitExcludePattern(e, prefix));
  return { file, added: ensureIgnoreEntriesInFile(file, patterns) };
}

/**
 * Re-query Git after writing `.git/info/exclude` to verify that every Posture 3 path is genuinely
 * untracked and ignored (higher-priority `.gitignore` negations like `!/.waffle/` can override
 * `.git/info/exclude`). Fails closed when Git cannot answer.
 *
 * @param {string} cwd
 * @param {string[]} paths project-relative paths to verify
 * @param {(args: string[], input?: string) => { status: number|null, stdout: string, error?: Error }} [runGit]
 * @returns {{ ok: boolean, error: string|null, tracked: string[], uncovered: string[] }}
 */
export function verifyExcludeCoverage(cwd, paths, runGit = defaultRunGit(cwd)) {
  const unique = [...new Set(paths)];
  if (!unique.length) return { ok: true, error: null, tracked: [], uncovered: [] };
  const status = gitIgnoreStatus(cwd, unique, runGit);
  if (!status) {
    return {
      ok: false,
      error: '--exclude: could not verify Git ignore/tracking status',
      tracked: [],
      uncovered: [],
    };
  }
  const tracked = unique.filter((p) => status.tracked.has(p));
  const uncovered = unique.filter(
    (p) => !status.tracked.has(p) && !status.ignored.has(p) && !status.beyondSymlink.has(p),
  );
  return { ok: tracked.length === 0 && uncovered.length === 0, error: null, tracked, uncovered };
}

/**
 * The exact inverse of `ensureGitignoreEntries` — strip the entries wafflestack offered, for
 * `uninstall` (#182). As literal as its twin: only a line EXACTLY equal to one of `entries` is
 * removed (no marker-to-blank heuristic — the marker doesn't bound the block). The marker goes only
 * when left labelling nothing; every other byte, including the file's EOL habit (CRLF stays CRLF), survives.
 *
 * @param {string} cwd
 * @param {Iterable<string>} entries
 * @returns {string[]} the entries actually removed
 */
export function removeGitignoreEntries(cwd, entries) {
  const gi = path.join(cwd, '.gitignore');
  if (!exists(gi)) return [];
  /** @type {Set<string>} */
  const targets = new Set();
  for (const raw of entries) {
    const entry = String(raw).trim();
    if (entry) targets.add(entry);
  }
  if (!targets.size) return [];

  const text = fs.readFileSync(gi, 'utf8');
  const endsWithNewline = text.endsWith('\n');
  // Rejoin with the terminator the file ACTUALLY uses: `split(/\r?\n/)` drops the `\r`, so a bare
  // `join('\n')` rewrote a CRLF `.gitignore` to LF — a whole-file diff in a file we don't own. The
  // FIRST terminator wins (the file's habit), not the majority (an append leaves LF the majority).
  const eol = text.match(/\r\n|\n/)?.[0] === '\r\n' ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  // `split` leaves a trailing '' for a newline-terminated file; drop it so it cannot be mistaken
  // for a blank line, and restore the habit on the way out.
  if (endsWithNewline) lines.pop();

  /** @type {string[]} */
  const removed = [];
  /** @type {string[]} */
  const kept = [];
  for (const line of lines) {
    if (targets.has(line.trim())) removed.push(line.trim());
    else kept.push(line);
  }
  if (!removed.length) return [];

  // Drop a marker now labelling an empty block (next line blank or EOF), plus the blank separator
  // above it. Marked and filtered in a second pass so an in-place splice can't shift indices mid-walk.
  /** @type {Set<number>} */
  const orphaned = new Set();
  for (let i = 0; i < kept.length; i++) {
    if (kept[i].trim() !== GITIGNORE_MARKER) continue;
    const next = kept[i + 1];
    if (next !== undefined && next.trim() !== '') continue; // still labelling something — keep it
    orphaned.add(i);
    if (i > 0 && kept[i - 1].trim() === '') orphaned.add(i - 1);
  }
  const final = kept.filter((_, i) => !orphaned.has(i));

  const out = final.length ? final.join(eol) + (endsWithNewline ? eol : '') : '';
  fs.writeFileSync(gi, out);
  return removed;
}

/**
 * The `.gitignore` entries wafflestack recommends for a `project` — the set behind `--gitignore`
 * and the setup playbook: `BASELINE_GITIGNORE_ENTRIES`, plus the resolved `git.worktreesDir` when
 * a stack declares it. Ignoring OTHER rendered output is a separate case-by-case opt-in that pairs
 * with `doctor --allow-missing` (presence, never integrity). See `docs/gitignore.md`.
 *
 * @param {Toolkit} toolkit
 * @param {ProjectConfig} project
 * @returns {string[]}
 */
export function recommendedGitignoreEntries(toolkit, project) {
  const entries = [...BASELINE_GITIGNORE_ENTRIES];
  for (const name of project.stacks ?? []) {
    const stack = toolkit.stacks.get(name);
    if (!stack || !('git.worktreesDir' in stack.config)) continue;
    const resolve = makeResolver(stack, project.values ?? {}, project.targets?.[0] ?? 'claude');
    const dir = resolve('git.worktreesDir');
    if (dir) {
      const normalized = `${String(dir).replace(/\/+$/, '')}/`; // dir-only match, no double slash
      if (!entries.includes(normalized)) entries.push(normalized);
    }
    break; // stacks share the one key; a single worktrees dir is enough
  }
  return entries;
}

/**
 * In-place rename of a legacy `bundles:` key to `stacks:` on a parsed YAML Document (#59); mutating
 * the key scalar preserves its value node and comments. Idempotent (false when nothing to rename).
 * `doc` stays `any` — the code walks the raw CST-ish `contents.items` list, `?.`-guarding every hop.
 *
 * @param {any} doc a parsed YAML Document (from `YAML.parseDocument`)
 * @returns {boolean} true when it renamed the key
 */
export function renameLegacyStacksKey(doc) {
  if (doc.has('stacks') || !doc.has('bundles')) return false;
  const pair = doc.contents?.items?.find((/** @type {any} */ p) => (p.key?.value ?? String(p.key)) === 'bundles');
  if (!pair) return false;
  pair.key.value = 'stacks';
  return true;
}

/**
 * Drop `include:` entries from a parsed YAML Document IN PLACE, so the surviving items keep their
 * comments; an emptied `include:` key is deleted. Idempotent (`[]` when nothing matched).
 *
 * @param {any} doc a parsed YAML Document (from `YAML.parseDocument`)
 * @param {(ref: string) => boolean} shouldDrop
 * @returns {string[]} the dropped refs, in file order
 */
export function dropIncludeEntries(doc, shouldDrop) {
  const seq = doc.get('include', true);
  if (!seq || !Array.isArray(seq.items)) return [];
  /** @type {string[]} */
  const dropped = [];
  seq.items = seq.items.filter((/** @type {any} */ node) => {
    const ref = node && typeof node === 'object' && 'value' in node ? node.value : node;
    if (typeof ref !== 'string' || !shouldDrop(ref)) return true;
    dropped.push(ref);
    return false;
  });
  if (dropped.length && !seq.items.length) doc.delete('include');
  return dropped;
}

/**
 * BYTE-VERBATIM update of an EXISTING scalar at `keyPath` in a YAML file's raw TEXT — the value-side
 * twin of `renameLegacyStacksKey`, and the only sanctioned write to `.waffle/waffle.yaml`. It never
 * CREATES anything and splices only the scalar's own bytes, because `doc.setIn` would reflow the whole
 * file and create a pin the consumer never chose (#372; #386 F2 — creation, not comment-loss, is why).
 * Quoting style survives; a block scalar that can't splice safely falls back to a full re-serialize.
 *
 * @param {string} source the raw text of a YAML file
 * @param {(string|number)[]} keyPath e.g. `['config', 'doctor', 'toolkitRef']`
 * @param {string} value
 * @returns {string|null} the rewritten text, or null when not one byte may change
 */
export function setScalarIn(source, keyPath, value) {
  const doc = YAML.parseDocument(source);
  if (doc.errors?.length) return null; // a config that does not parse is not one we may half-write
  const node = doc.getIn(keyPath, true);
  // Duck-typed, exactly like `renameLegacyStacksKey`: a Scalar carries `value`; a YAMLMap/YAMLSeq
  // carries `items` (and would be a config shape we must not flatten into a string).
  if (!node || typeof node !== 'object' || !('value' in node) || 'items' in node) return null;
  if (node.value === value) return null;

  const spliced = spliceScalar(source, node, keyPath, value);
  if (spliced !== null) return spliced;

  node.value = value; // the fallback: the right value, in a file the serializer has reflowed
  return doc.toString();
}

/**
 * Replace ONLY `node`'s own source bytes with `value` in its existing scalar style, proving the result
 * re-parses to that value at that path (null when it can't — the caller re-serializes). `node.range`'s
 * `valueEnd` ends the token before any trailing comment, so the splice can't touch a comment or line.
 *
 * @param {string} source
 * @param {any} node the live Scalar at `keyPath`
 * @param {(string|number)[]} keyPath
 * @param {string} value
 * @returns {string|null}
 */
function spliceScalar(source, node, keyPath, value) {
  const [start, valueEnd] = node.range ?? [];
  if (typeof start !== 'number' || typeof valueEnd !== 'number') return null;
  // `yaml` re-quotes when the style can't hold the value (a `PLAIN` `yes`) — a quote we then WANT.
  const token = YAML.stringify(value, { defaultStringType: node.type, lineWidth: 0 }).trimEnd();
  const next = `${source.slice(0, start)}${token}${source.slice(valueEnd)}`;
  // RE-PARSING IS THE PROOF, and the ONE gate: a block scalar's multi-line token trips it and falls
  // back to a re-serialize. Deliberately NO cheap pre-check — it would reject exactly these inputs and
  // could never fail alone, the branch-that-cannot-fail defect #386 exists to remove.
  const check = YAML.parseDocument(next);
  return !check.errors?.length && check.getIn(keyPath) === value ? next : null;
}

/**
 * BYTE-VERBATIM append of string `values` to the TOP-LEVEL sequence `key` — the sequence twin of
 * `setScalarIn` (#575). Splices a block sequence after its last item, expands an empty `[]` to block
 * items, or appends an absent key at EOF; every other line stays byte-identical.
 *
 * @param {string} source the raw text of a YAML file
 * @param {string} key a top-level mapping key, e.g. `include`
 * @param {string[]} values
 * @returns {string|null} the rewritten text, or null when it can't splice (the caller re-serializes)
 */
export function appendSeqIn(source, key, values) {
  const doc = YAML.parseDocument(source);
  if (doc.errors?.length || !YAML.isMap(doc.contents) || doc.contents.flow || !values.length) return null;
  const pair = doc.contents.items.find((p) => YAML.isScalar(p.key) && p.key.value === key);
  const current = pair ? doc.get(key) : [];
  if (!YAML.isSeq(current) && !Array.isArray(current)) return null;
  const expected = { ...doc.toJSON(), [key]: [...(Array.isArray(current) ? current : current.toJSON()), ...values] };
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const items = (/** @type {string} */ indent) =>
    values.map((v) => `${indent}- ${YAML.stringify(v, { lineWidth: 0 }).trimEnd()}`);

  let next = null;
  const node = /** @type {any} */ (pair?.value);
  if (!pair) {
    const body = source.length && !source.endsWith('\n') ? `${source}${eol}` : source;
    next = `${body}${key}:${eol}${items('  ').join(eol)}${eol}`;
  } else if (node.flow && node.items.length === 0) {
    const keyStart = /** @type {any} */ (pair.key).range[0];
    const keyEnd = /** @type {any} */ (pair.key).range[1];
    if (!/^[ \t]*:[ \t]*\[[ \t]*\]$/.test(source.slice(keyEnd, node.range[1]))) return null;
    const keyIndent = source.slice(source.lastIndexOf('\n', keyStart - 1) + 1, keyStart);
    const nl = source.indexOf('\n', node.range[1]);
    const cut = nl === -1 ? source.length : source[nl - 1] === '\r' ? nl - 1 : nl; // a trailing comment stays on the key line
    const lines = items(`${keyIndent}  `).map((l) => `${eol}${l}`).join('');
    next = `${source.slice(0, keyEnd)}:${source.slice(node.range[1], cut)}${lines}${source.slice(cut)}`;
  } else if (!node.flow && node.items.length) {
    const last = node.items.at(-1);
    if (!YAML.isScalar(last) || !last.range) return null;
    const lineStart = source.lastIndexOf('\n', last.range[0] - 1) + 1;
    const dash = /^([ \t]*)-[ \t]+$/.exec(source.slice(lineStart, last.range[0]));
    if (!dash) return null;
    const nl = source.indexOf('\n', last.range[1]);
    const lines = items(dash[1]).map((l) => `${l}${eol}`).join('');
    next = nl === -1 ? `${source}${eol}${lines}` : `${source.slice(0, nl + 1)}${lines}${source.slice(nl + 1)}`;
  }
  return proven(next, expected);
}

/**
 * BYTE-VERBATIM removal of the TOP-LEVEL sequence `key`'s string entries matching `shouldDrop` — the
 * inverse of `appendSeqIn`. Cuts each dropped block item's whole line; an emptied sequence (block or a
 * one-line flow) loses its key lines too, as `dropIncludeEntries` deletes it. A partly-kept flow → null.
 *
 * @param {string} source the raw text of a YAML file
 * @param {string} key a top-level mapping key, e.g. `eject`
 * @param {(entry: string) => boolean} shouldDrop
 * @returns {string|null} the rewritten text, or null when nothing matched or it can't splice
 */
export function removeSeqIn(source, key, shouldDrop) {
  const doc = YAML.parseDocument(source);
  if (doc.errors?.length || !YAML.isMap(doc.contents)) return null;
  const pair = doc.contents.items.find((p) => YAML.isScalar(p.key) && p.key.value === key);
  const node = /** @type {any} */ (pair?.value);
  if (!YAML.isSeq(node)) return null;
  const drop = (/** @type {any} */ n) => YAML.isScalar(n) && typeof n.value === 'string' && shouldDrop(n.value);
  const dropped = /** @type {any[]} */ (node.items.filter(drop));
  if (!dropped.length) return null;
  const kept = node.items.filter((/** @type {any} */ n) => !drop(n));
  const expected = doc.toJSON();
  if (kept.length) expected[key] = kept.map((/** @type {any} */ n) => n.toJSON());
  else delete expected[key];

  /** @type {[number, number][]} */
  const cuts = [];
  if (!kept.length) {
    const keyStart = /** @type {any} */ (pair).key.range[0];
    if (lineStartOf(source, keyStart) !== keyStart) return null;
    cuts.push([keyStart, lineEndOf(source, node.flow ? node.range[1] : /** @type {any} */ (node.items.at(-1)).range[1])]);
  } else if (node.flow) {
    return null;
  } else {
    for (const n of dropped) {
      const start = lineStartOf(source, n.range[0]);
      const end = lineEndOf(source, n.range[1]);
      if (!/^[ \t]*-[ \t]+$/.test(source.slice(start, n.range[0]))) return null;
      if (!/^[ \t]*(#[^\n]*)?\r?\n?$/.test(source.slice(n.range[1], end))) return null;
      cuts.push([start, end]);
    }
  }
  let next = source;
  for (const [start, end] of cuts.reverse()) next = `${next.slice(0, start)}${next.slice(end)}`;
  return proven(next, expected);
}

/**
 * BYTE-VERBATIM rename of a TOP-LEVEL plain-scalar key — the text twin of `renameLegacyStacksKey`.
 *
 * @param {string} source the raw text of a YAML file
 * @param {string} from
 * @param {string} to
 * @returns {string|null} the rewritten text, or null when `from` is absent, `to` exists, or it can't splice
 */
export function renameKeyIn(source, from, to) {
  const doc = YAML.parseDocument(source);
  if (doc.errors?.length || !YAML.isMap(doc.contents) || doc.has(to)) return null;
  const pair = doc.contents.items.find((p) => YAML.isScalar(p.key) && p.key.value === from);
  const keyNode = /** @type {any} */ (pair?.key);
  if (!keyNode || keyNode.type !== 'PLAIN' || source.slice(keyNode.range[0], keyNode.range[1]) !== from) return null;
  const { [from]: value, ...rest } = doc.toJSON();
  return proven(`${source.slice(0, keyNode.range[0])}${to}${source.slice(keyNode.range[1])}`, { ...rest, [to]: value });
}

const lineStartOf = (/** @type {string} */ s, /** @type {number} */ i) => s.lastIndexOf('\n', i - 1) + 1;
const lineEndOf = (/** @type {string} */ s, /** @type {number} */ i) => (s.indexOf('\n', i) + 1 || s.length);

/** Re-parsing is the proof: the whole document must equal the intended edit, or nothing splices. */
function proven(/** @type {string|null} */ next, /** @type {unknown} */ expected) {
  if (next === null) return null;
  const check = YAML.parseDocument(next);
  return !check.errors?.length && isDeepStrictEqual(check.toJSON(), expected) ? next : null;
}

/**
 * Load `.waffle/waffle.yaml` with the gitignored local overlay merged over it, falling back through
 * the legacy names; legacy reads push deprecation notes onto `notes`. `{ canonical: true }` skips the
 * overlay (#317) — committed inputs only, the render the shared lock records. See the render docblock.
 *
 * @param {string} cwd
 * @param {string[]} [notes] collects deprecation notes for the caller to surface
 * @param {{ canonical?: boolean, localConfigDir?: string }} [options] `canonical` skips the local overlay entirely
 * @returns {ProjectConfig}
 */
export function loadProjectConfig(cwd, notes = [], { canonical = false, localConfigDir = cwd } = {}) {
  const cfgPath = resolveConfigFile(cwd);
  if (!exists(cfgPath.file)) {
    throw new Error(`${CONFIG_FILE} not found in ${cwd} — run \`wafflestack setup\` first`);
  }
  if (cfgPath.legacy) notes.push(cfgPath.note);
  let cfg = readYaml(cfgPath.file) ?? {};
  const localPath = resolveLocalConfigFile(localConfigDir);
  if (!canonical && exists(localPath.file)) {
    if (localPath.legacy) notes.push(localPath.note);
    cfg = deepMerge(cfg, readYaml(localPath.file) ?? {});
  }

  // Raw and unvalidated (parsed YAML); the `bad` check below is what proves it a Target[].
  /** @type {any[]} */
  const targets = cfg.targets ?? VALID_TARGETS;
  const bad = targets.filter((t) => !VALID_TARGETS.includes(t));
  if (bad.length) {
    throw new Error(`invalid targets in ${CONFIG_FILE}: ${bad.join(', ')} (valid: ${VALID_TARGETS.join(', ')})`);
  }

  // The consumer `bundles:` key was renamed to `stacks:` in 0.10.0 (#59); read the legacy key as a
  // fallback (`stacks:` wins), pushing a deprecation note pointing at `wafflestack upgrade`.
  let rawStacks;
  if (cfg.stacks !== undefined) {
    rawStacks = cfg.stacks;
    if (cfg.bundles !== undefined) {
      notes.push(
        `both \`stacks:\` and the legacy \`bundles:\` key are set in ${CONFIG_FILE} — using \`stacks:\`; the \`bundles:\` key is ignored (remove it)`,
      );
    }
  } else if (cfg.bundles !== undefined) {
    rawStacks = cfg.bundles;
    notes.push(
      `legacy \`bundles:\` key in ${CONFIG_FILE} is deprecated — run \`wafflestack upgrade\` to rename it to \`stacks:\``,
    );
  } else {
    rawStacks = [];
  }

  // A `stacks:` entry is either a bare built-in name or a `{ name, source, ref }` external source
  // (#88); split and validate here, `render` resolves each via `loadToolkitWithSources`.
  const { stacks, externalStacks } = normalizeStackEntries(rawStacks);

  return {
    targets,
    stacks,
    externalStacks,
    include: cfg.include ?? [],
    values: cfg.config ?? {},
    eject: cfg.eject ?? [],
    modelInvocation: normalizeModelInvocation(cfg.skills, CONFIG_FILE),
  };
}

// Keys a `{ name, source, ref }` external stack entry may carry; an unknown key is rejected (typo-catch).
const STACK_ENTRY_KEYS = new Set(['name', 'source', 'ref', 'acknowledgedChecks']);

/**
 * Classify an external stack `source:` as a `'git'` URL (scheme, scp-style `user@host:…`, or a
 * trailing `.git`) or a local `'path'`. Records the classification only — nothing is fetched yet.
 *
 * @param {string} source
 * @returns {'git' | 'path'}
 */
export function classifyStackSource(source) {
  const s = String(source).trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return 'git'; // scheme://host/…
  if (/^[^/@\s]+@[^/@\s]+:/.test(s)) return 'git'; // git@host:owner/repo(.git)
  if (/\.git\/?$/.test(s)) return 'git'; // …/repo.git
  return 'path';
}

/**
 * Normalize a raw `stacks:` list into built-in names plus external `{ name, source, ref }` sources,
 * failing loudly on a malformed entry (#88): a git source must be pinned with `ref`, a local path must
 * not. Stack names must be unique across all entries; `render` resolves each via `loadToolkitWithSources`.
 *
 * @param {any} raw the raw `stacks:` value as parsed from YAML
 * @returns {{ stacks: string[], externalStacks: ExternalStackEntry[] }}
 */
export function normalizeStackEntries(raw) {
  if (raw === undefined || raw === null) return { stacks: [], externalStacks: [] };
  if (!Array.isArray(raw)) {
    throw new Error(
      `\`stacks:\` in ${CONFIG_FILE} must be a list of stack names or { name, source } mappings`,
    );
  }
  /** @type {string[]} */
  const stacks = [];
  /** @type {ExternalStackEntry[]} */
  const externalStacks = [];
  /** @type {Map<string, number>} */
  const seen = new Map(); // stack name -> 1-based entry position, for collision reporting

  raw.forEach((entry, i) => {
    const pos = i + 1;
    let name;
    if (typeof entry === 'string') {
      name = entry.trim();
      if (!name) throw new Error(`stack entry #${pos} in ${CONFIG_FILE} is empty — give it a stack name`);
      stacks.push(name);
    } else if (isPlainObject(entry)) {
      name = typeof entry.name === 'string' ? entry.name.trim() : '';
      if (!name) {
        throw new Error(
          `stack entry #${pos} in ${CONFIG_FILE} is a mapping without a \`name:\` — an external source needs \`{ name, source }\``,
        );
      }
      const unknown = Object.keys(entry).filter((k) => !STACK_ENTRY_KEYS.has(k));
      if (unknown.length) {
        throw new Error(
          `external stack "${name}" in ${CONFIG_FILE} has unknown key(s) ${unknown.join(', ')} — allowed: ${[...STACK_ENTRY_KEYS].join(', ')}`,
        );
      }
      if (typeof entry.source !== 'string' || !entry.source.trim()) {
        throw new Error(
          `external stack "${name}" in ${CONFIG_FILE} must declare a non-empty \`source:\` (a git URL or a local path)`,
        );
      }
      const source = entry.source.trim();
      const sourceType = classifyStackSource(source);

      let ref;
      if (entry.ref !== undefined) {
        if (typeof entry.ref !== 'string' || !entry.ref.trim()) {
          throw new Error(
            `external stack "${name}" in ${CONFIG_FILE} has an empty \`ref:\` — pin it to a tag, branch, or commit, or remove it`,
          );
        }
        ref = entry.ref.trim();
      }
      if (sourceType === 'git') {
        if (!ref) {
          throw new Error(
            `external stack "${name}" in ${CONFIG_FILE} has a git \`source:\` (${source}) but no \`ref:\` — pin it to a tag, branch, or commit for reproducible installs`,
          );
        }
      } else if (ref !== undefined) {
        throw new Error(
          `external stack "${name}" in ${CONFIG_FILE} has a local-path \`source:\` (${source}); \`ref:\` is only valid for a git source — remove it`,
        );
      }
      let acknowledgedChecks;
      if (entry.acknowledgedChecks !== undefined) {
        if (typeof entry.acknowledgedChecks !== 'string' || !entry.acknowledgedChecks.trim()) {
          throw new Error(
            `external stack "${name}" in ${CONFIG_FILE} has an empty \`acknowledgedChecks:\` — record the digest \`render\` prints after reviewing the stack's check commands, or remove it`,
          );
        }
        acknowledgedChecks = entry.acknowledgedChecks.trim();
      }
      externalStacks.push({ name, source, sourceType, ref: ref ?? null, ...(acknowledgedChecks ? { acknowledgedChecks } : {}) });
    } else {
      throw new Error(
        `stack entry #${pos} in ${CONFIG_FILE} must be a stack name or a { name, source } mapping (got ${entry === null ? 'null' : typeof entry})`,
      );
    }

    // A name must appear once across ALL entries — built-in or external — so an external source
    // can't silently shadow a built-in (or another source) of the same name.
    if (seen.has(name)) {
      throw new Error(
        `stack "${name}" in ${CONFIG_FILE} is declared more than once (entries #${seen.get(name)} and #${pos}) — each stack name must be unique across all sources`,
      );
    }
    seen.set(name, pos);
  });

  return { stacks, externalStacks };
}

/**
 * Reserved `harness.*` template values, resolved per output target. Not declared in any stack; a
 * project may override any sub-key via `config.harness.<sub>`. Typed as the precise per-key shape
 * INTERSECTED with a string index signature so both keyed and `[sub]` access stay typed.
 *
 * @type {{
 *   assistantName: Record<Target, string>,
 *   attributionPath: Record<Target, string>,
 *   skillsDir: Record<Target, string>,
 *   agentsDir: Record<Target, string>,
 *   actionRef: string,
 *   actionVersion: string,
 *   apiKeySecret: string,
 * } & Record<string, string | Record<string, string>>}
 */
export const HARNESS_BUILTINS = {
  assistantName: { claude: 'Claude', codex: 'Codex', 'agents-dir': 'Codex' },
  attributionPath: { claude: 'claude-code', codex: 'Codex', 'agents-dir': 'Codex' },
  // Where rendered skills live from that target's POV, for path-referencing content.
  skillsDir: { claude: '.claude/skills', codex: '.agents/skills', 'agents-dir': '.agents/skills' },
  // Where rendered agent definitions live from that target's POV. codex points at `.agents/agents`,
  // NOT the `.codex/agents/<name>.toml` it emits (#156): the TOML carries no `identity`, and keeping
  // codex/agents-dir in lockstep lets `renderSkill` dedupe their shared `.agents/skills` output.
  agentsDir: { claude: '.claude/agents', codex: '.agents/agents', 'agents-dir': '.agents/agents' },
  // CI workflow dispatcher (#131): the default identity spliced into rendered GitHub-workflow
  // `uses:`/`with:` lines, overridable via `config.harness.*` without ejecting. Target-independent
  // scalars; the values reproduce today's pinned action byte-for-byte so `doctor` stays clean.
  actionRef: 'anthropics/claude-code-action',
  actionVersion: '6c0083bb7289c31716797a039b6367b3079cc46e # v1.0.162',
  apiKeySecret: 'ANTHROPIC_API_KEY',
};

/**
 * Injection-guard patterns for reserved `harness.*` keys rendering into CI workflows (#131) or agent
 * instructions (#156): reject `${{`, quotes, newlines. Enforced at render and checked by `validate`.
 * Keyed by sub-key; a `harness.<sub>` with no entry is unguarded.
 *
 * @type {Record<string, string>} sub-key → anchored regex source
 */
export const HARNESS_PATTERNS = {
  // Relative repo paths spliced into content an agent executes against: no spaces, quotes, `${{`, or `..`.
  agentsDir: '^[A-Za-z0-9._/-]+$',
  skillsDir: '^[A-Za-z0-9._/-]+$',
  // `owner/repo[/path]` slug spliced bare into `uses:`: strict, no `@`/`${{`/quotes.
  actionRef: '^[A-Za-z0-9._/-]+$',
  // Git ref + preserved `# vX.Y.Z` comment after the `@`: no `${{`/quotes; `#`/spaces allowed.
  actionVersion: "^(?!.*\\$\\{\\{)[^'\"\\r\\n]*$",
  // Secret name inside `${{ secrets.<NAME> }}`: a GitHub identifier, so it can't close/inject.
  apiKeySecret: '^[A-Za-z_][A-Za-z0-9_]*$',
};

/**
 * Resolver for a stack rendering to `target`:
 * - `harness.<sub>` — project override (scalar for all targets, or per-target map),
 *   falling back to the built-in for `target`, then to a `runtime` value (#461).
 * - `<key>.flag.<on|off>` — the token the stack's `flag:` map names; stack-authored, so no
 *   project value is consulted (#486).
 * - a key declaring `omitWhenEmpty: <gate>` — `""` while the gate key resolves empty (#612).
 * - anything else — project config value, else the stack-declared default.
 *
 * @param {Stack} stack
 * @param {Record<string, any>} values the project `config:` values
 * @param {Target} target
 * @param {Record<string, string|undefined>} [runtime] reserved `harness.*` values known only to the
 *   running CLI — `toolkitVersion`, the `package.json` version the lock records as `toolkitVersion`
 * @returns {(key: string) => any} resolves a template key to its value (undefined when unset)
 */
export function makeResolver(stack, values, target, runtime = {}) {
  /** @type {(key: string) => any} */
  const resolve = (key) => {
    if (key.startsWith('harness.')) {
      const sub = key.slice('harness.'.length);
      const override = lookupPath(values, key);
      let v;
      if (override !== undefined) {
        v = isPlainObject(override) ? override[target] : override;
      }
      if (v === undefined) {
        // Built-ins are usually a per-target map (Claude vs Codex); a target-independent value
        // (the CI dispatcher pin) is a plain scalar applying to every target.
        const builtin = HARNESS_BUILTINS[sub];
        v = isPlainObject(builtin) ? builtin[target] : builtin;
      }
      if (v === undefined) v = runtime[sub];
      return v;
    }
    const flag = stack.config[key] === undefined ? parseFlagPlaceholder(key) : null;
    if (flag) return stack.config[flag.key]?.flag?.[flag.side];
    const gate = stack.config[key]?.omitWhenEmpty;
    if (typeof gate === 'string' && gate !== key) {
      const cycle = omitWhenEmptyCycle(key, stack.config);
      if (cycle) throw new Error(`stack ${stack.name}: omitWhenEmpty chain ${cycle.join(' → ')} is a cycle`);
      if (isEmptyValue(resolve(gate))) return '';
    }
    const v = lookupPath(values, key);
    if (v !== undefined) return v;
    return stack.config[key]?.default;
  };
  return resolve;
}

/**
 * The `omitWhenEmpty:` chain from `key` when it loops back on itself (e.g. `[a, b, a]`), else null.
 * @param {string} key
 * @param {Record<string, any>} config
 * @returns {string[]|null}
 */
export function omitWhenEmptyCycle(key, config) {
  const chain = [key];
  for (let k = config?.[key]?.omitWhenEmpty; typeof k === 'string'; k = config?.[k]?.omitWhenEmpty) {
    chain.push(k);
    if (chain.indexOf(k) < chain.length - 1) return chain;
  }
  return null;
}

/** `omitWhenEmpty:` (#612) treats an unset, null, blank, or `[]` gate value as empty. */
export const isEmptyValue = (/** @type {unknown} */ v) =>
  v === undefined || v === null || (Array.isArray(v) ? v.length === 0 : typeof v === 'string' && !v.trim());

/** Config keys a release removed (#612): render refuses a config still setting one, naming the replacement. */
export const RETIRED_CONFIG_KEYS = {
  'docs.voiceGuardrailSection': {
    version: '0.18.0',
    remedy:
      'set `docs.protectedDocs` (a list of repo paths/globs; `[]` renders no guardrail) — `wafflestack upgrade` migrates the committed config',
  },
};

/**
 * One problem per retired key `values` still sets.
 * @param {Record<string, any>} values
 * @returns {string[]}
 */
export function retiredConfigProblems(values) {
  return Object.entries(RETIRED_CONFIG_KEYS)
    .filter(([key]) => lookupPath(values ?? {}, key) !== undefined)
    .map(([key, { version, remedy }]) => `config.${key} was removed in ${version} — ${remedy}`);
}

/**
 * @param {any} v
 * @returns {v is Record<string, any>}
 */
function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
