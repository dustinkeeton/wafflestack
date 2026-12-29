# Committing vs. gitignoring the rendered output

wafflestack renders your chosen agents and skills into harness-native files — `.claude/`,
`.codex/`, `.agents/` — and records a hash of every one of them in `.waffle/waffle.lock.json`.
Those files are generated. **Should they go in git?**

Usually yes. But it is a real trade-off, and the case for ignoring them is not a bad one.
This guide argues both sides so you can pick deliberately.

> [!NOTE]
> **This guide is for repos that *consume* wafflestack** — you install the toolkit over `npx`
> and it renders agent files into your project. The toolkit's own repository appears here only
> as a labelled case study; it self-hosts (it holds both the stack sources *and* its own
> render), which gives it problems you do not have. Where that matters, this guide says so.

> [!IMPORTANT]
> **The render and the lock are two separate decisions.** Most of the value — knowing your
> team is on the same source, and a CI check that means anything — comes from committing the
> **lock**, not the render. You can ignore part or even all of the render and still get real
> guarantees. What you cannot do is ignore the **lock**: a missing lock fails `doctor`
> unconditionally, and no flag changes that.
>
> The catch, if you ignore *every* render: plain `doctor` will not be your gate — it **fails on
> purpose** when no rendered file is present, rather than passing on an empty set. Give it
> `--verify-render` and it becomes one again, by *reproducing* the render instead of reading it.
> See [Posture 2b](#posture-2b-commit-the-lock-only).

---

## Worktree and fresh-clone setup

Committed custom skills/agents and ignored generated Wafflestack resources can coexist.
Run `wafflestack prepare-worktree --cwd /absolute/checkout --json` after checkout creation
and before starting Claude or Codex; require exit 0. Fresh clones need setup too when
outputs are ignored. See [worktree setup](worktree-setup.md) for the pinned bootstrap,
T3/Codex/Claude adapters, overlay policy and readiness/conflict contract.

Claude 2.1.317 was observed to fall back to main's skills/agents only when the respective
local directory is absent; empty or custom-only directories shadow that fallback. Codex
0.156.1 and 0.154.0-alpha.6.2 did not discover main-only skills in those cases (#820, #819).
These observations are not a provisioning guarantee. Keep custom resources committed,
prepare complete local output, and retain personal skills as a separate additive source.
Never symlink a whole harness directory to main: writes and branch versions would mix.

## The short version

| If you… | Commit the render? | Commit the lock? |
| --- | --- | --- |
| Work on a team, or run agents in CI — **most readers** | **Yes** | **Yes** |
| Would rather not track *some* generated files (the `.waffle/` overview docs, a harness you don't use) | Partly — ignore a subset | **Yes** |
| Want **zero** generated files in review | No | **Yes** — and gate with `--verify-render` |
| Just want agent tooling in your own working copy | No | No |

The last row forfeits everything wafflestack's CI story offers. That is sometimes exactly the
right call — see [Posture 3](#posture-3-ignore-both--a-purely-local-waffle).

---

## What committing the render buys you

**A fresh clone just works.** Your teammate clones the repo and their agent files are
already there. No toolkit, no `npx`, no Node, no `render` step, no onboarding paragraph
explaining any of it. For most teams this alone settles the question.

**CI agents can read the skills at all.** This is the one that surprises people. A
CI-dispatched agent harness reads `.claude/skills/` out of the checkout. If the render is
gitignored, the checkout does not contain it — there is *nothing for CI to read*. Either the
skills are in git, or CI renders them itself, or your CI agents have no skills. The shipped
`waffle-*` workflows render for themselves (#615). Before a job reads a skill, it renders any
missing `.claude/` file (the only harness these jobs read) from the lock's **release** pin, fetched only
from the repo `doctor.toolkitRef` names. With the render committed, that step does nothing. A
lock with no release pin fails the job with a remedy.

**Your agents' actual behavior becomes reviewable.** Change a config value, add an extension,
or upgrade the toolkit, and the re-rendered output lands in the same pull request. A reviewer
sees what changed in the agent's *instructions* — not just a config key they have to mentally
compile into behavior. This is the benefit that no other posture can hand back to you.

**The drift gate gets teeth** — though this one comes from the lock, not the render. See
below.

## What committing the render costs you

**Diff noise.** Every config change, extension edit, or toolkit upgrade drags rendered output
through the pull request. A one-line config change can touch a dozen generated files. The
signal-to-noise ratio of your diffs goes down, and reviewers learn to skim past the `.claude/`
churn — which is a habit you did not want to teach them.

**Merge conflicts on generated files.** The lock is a single JSON file of hashes that *every*
render touches, so two long-lived branches that both re-render will collide on it. Generated
files conflict in the least interesting way possible — nobody wants to hand-resolve a merge
in output they did not write.

**A re-render-and-commit discipline, on everyone.** Change config or an extension, and you
must re-render and commit the result or the `doctor` check reds your PR. It is a small tax,
paid often, by every contributor.

**A committed generated file invites hand-edits.** Someone will eventually "just fix" a typo
directly in `.claude/skills/<name>/SKILL.md`, and the next `render` will silently overwrite
it. **This is the one the lock inverts** — see the case study below.

> [!NOTE]
> **A cost you will read about elsewhere and do not actually pay: duplicate copies.** In the
> wafflestack repo, committing the render means a *second* copy of every skill in the tree —
> the stack source and its render — so code search returns everything twice. **Your repo does
> not contain `stacks/**`.** The source lives in the toolkit, fetched over `npx`. In your tree
> the rendered `.claude/` is the *only* copy of anything. No double grep hits, no search
> pollution. That argument is a self-hosting artifact; ignore it.

---

## Case study: the toolkit's own repo made the call three times

> [!NOTE]
> **This is the wafflestack repo, not a consumer repo** — it self-hosts, so it holds the stack
> sources *and* its own render. Read it for the one insight that transfers to you. Half of its
> reasoning does not, and this section is explicit about which half.

The strongest argument against committing — *a committed copy invites edits to generated
files* — turns out to be **conditional**. The toolkit's own repository decided this twice, in
opposite directions, three days apart. The second decision explains why. A third, months later,
landed on Posture 2b — and it is the lock, not the render, that it kept.

### First: ignore the render (2026-07-01)

[`DECISIONS.md`](../DECISIONS.md#2026-07-01-gitignore-the-rendered-output-in-the-toolkit-repo-v050) — *Gitignore the rendered output in the toolkit repo*.
It ignored all rendered output **and the lock file**. The rationale:

> A committed second copy of every skill would pollute code search and invite edits to
> generated files — the one thing the toolkit forbids.

Two arguments there. **Only the second one is yours** — the "second copy" problem needs a repo
that holds both source and render, which is the toolkit's situation and not yours.

### Then: commit the render and the lock (2026-07-03)

[`DECISIONS.md`](../DECISIONS.md#2026-07-03-commit-the-self-render-and-arm-the-hygienedoctor-automation-loop) — *Commit the self-render and arm the hygiene/doctor
automation loop* — partially reversed it. The forcing function was concrete: activating a
CI-dispatched agent harness required it to read the **committed** `.claude/skills/`, and with
the render gitignored there was nothing in the checkout for CI to read.

The rationale, and the reason this case study is here:

> The 2026-07-01 rationale ("a committed copy invites edits to generated files") **inverts
> once the lock is committed**: the doctor gate *enforces* that generated files match the
> render, which gitignoring never could. Search pollution from the committed copies is the
> accepted cost of a live automation loop.

**The first sentence is the universal insight. Take it.** "Committing invites hand-edits" is
only true when you commit the render *without* the lock. Commit both, and `doctor` compares
every managed file against its recorded hash and fails the build on any local edit. The thing
you were afraid of becomes the thing you are protected from. Gitignoring the render never gave
you that protection — it just moved the files somewhere nobody could check them.

**The second sentence is not yours to take.** "Search pollution from the committed copies" is
the toolkit paying a self-hosting tax, and it is *accepting* that cost, not recommending it.
You have no committed copies to pollute anything. Do not let it talk you out of committing
your render.

What *does* transfer, as a genuine cost: contributors must commit the re-rendered output and
lock alongside the change that caused it, or the required check fails their PR.

### Then again: lock only (2026-10-29)

[`DECISIONS.md`](../DECISIONS.md#2026-10-29-the-toolkit-repo-commits-the-lock-not-its-self-render-777-part-of-775)
— *The toolkit repo commits the lock, not its self-render* — gitignored the render once more,
but **kept the lock**. The 2026-07-03 forcing function was gone: the paid CI hooks were removed
(#396), and the one live hook renders what it reads (#615). And the committed render had a cost
of its own here: the owner's local overlay re-rendered skills as tracked diffs that had to be
left out of every commit by hand.

Note what survived. `doctor --verify-render` still proves the committed config reproduces the
committed lock on every PR, so the insight above holds — the protection was always the lock's.
What the repo gave up is what [Posture 2b](#posture-2b-commit-the-lock-only) gives up:
a fresh clone or worktree has no skills until something renders them, so its tests render
into a temp dir and its delegate/autopilot skills render into every worktree they cut.

---

## How `doctor` actually behaves

Everything above depends on the drift gate, so be precise about what it does.
`doctor` reads the lock, hashes every file the lock tracks, and exits `1` on drift
(`installer/cli.mjs:69`).

| Situation | Without `--allow-missing` | With `--allow-missing` |
| --- | --- | --- |
| Lock file absent | **fail** | **fail** — the flag is never even consulted |
| Managed file absent | fail (`missing: <f>`) | pass (`missing (tolerated): <f>`) |
| A generated `.waffle/` doc absent — `CHEATSHEET.md`, `TEAM.md`, their HTML, `AVATARS.md`, `avatars/`, `waffle.reference.yaml` | pass (`absent (generated doc, optional): <f>`) | pass (same) |
| Managed file edited by hand — a generated doc included | **fail** (`modified: <f>`) | **fail** (`modified: <f>`) |
| **Every** managed file absent | fail — all of them missing | **fail** — a repo with no render is a repo that never rendered ([Posture 2b](#posture-2b-commit-the-lock-only)) |
| Config edited, never re-rendered | **pass** — see below | **pass** — see below |

> [!WARNING]
> **`--allow-missing` tolerates absent *rendered files*. It never tolerates an absent
> *lock*.** In `installer/lib/doctor.mjs` a missing lock returns `ok: false` and returns
> immediately — before the flag is read at all. A repo that gitignores its lock can never pass
> the CI doctor gate, with or without the flag.

The decisive line is the `driftOk` computation in `doctor.mjs`:

```js
const driftOk = modified.length === 0 && (allowMissing || missing.length === 0) && (!nothingPresent || verified);
```

Modified files fail either way. That is the whole point: the flag relaxes *presence*, never
*integrity*. (`verified` is `--verify-render` having reproduced the render — the one thing that
excuses an all-absent tree, because something was checked after all.)

The generated `.waffle/` overview docs never reach `missing` at all: an absent one is sorted
into a separate `absentDocs` list and reported as a note, flag or no flag. They are reading
material, not agent behavior, and consumers routinely gitignore them — so their absence is not
drift. A *present* copy is hashed like any other managed file, and a hand-edit to it still
fails. (`--gitignore` adds `.waffle/avatars/` for you; the five `.md`/`.html` files you add by
hand if you want them out too.)

### The one thing plain `doctor` cannot see: a forgotten re-render

Look again at the last row of that table. `doctor` compares your **files** to your **lock**. It
never asks whether either still reflects `.waffle/waffle.yaml`. So when you edit your config and
forget to re-render, the files and the lock go stale **together** — they still agree with each
other, and the check passes. Your agents keep behaving the old way, and nothing tells you.

`--verify-render` closes it. It renders your committed inputs — `.waffle/waffle.yaml`, your
extensions, the pinned toolkit — into a **temp directory**, hashes what the render *would*
produce, and compares that against your committed lock:

```yaml
# .waffle/waffle.yaml
config:
  doctor:
    flags: --verify-render
```

```
stale render: .claude/agents/docs-agent.md — the config would render different content than the lock records
the lock does not match what .waffle/waffle.yaml (+ .waffle/extensions/) would render — re-render and commit the result
```

Two properties are worth knowing. It **never touches your working tree** — the render goes to a
scratch dir that is deleted afterwards, so it is safe to run anywhere, including on a dirty
checkout. And it is **not circular**, which the obvious homemade version is: running `render`
and then `doctor` proves nothing, because `render` rewrites the very lock `doctor` then checks
against. Verifying against the *unmodified, committed* lock is what gives the answer meaning.

It costs a little: it needs the toolkit resolved (and the network, if you pull stacks from an
external `source:`), so it is slower than a pure hash check. That is why it is opt-in. Turn it on
if "someone changed the config and forgot to re-render" is a mistake your team can make — which
is most teams.

#### Your private overlay stays private — and the gate still works

`--verify-render` reproduces the render from your **committed** inputs. Your
`.waffle/waffle.local.yaml` overlay is not one of them — it is gitignored by design, so it does not
exist in a CI checkout. That is a fact about the overlay, and it is *not* a constraint on you,
because the lock is not built from the overlay either.

**The lock records the canonical render**: what `.waffle/waffle.yaml` + `.waffle/extensions/`
produce **on their own**. Everything committed is canonical; the local overlay never is. So:

- **Your working copy still gets your values.** Put a personal `git.botEmail` in the overlay and
  your rendered `.claude/` carries it, exactly as before. Nothing about your local setup changes.
- **The committed lock is byte-identical for everyone.** It describes the canonical render, so two
  teammates with different overlays produce the *same* lock. Neither one's commit reverts the
  other's.
- **CI reproduces it exactly**, having no overlay to miss. `--verify-render` goes green — it is a
  real gate, not a refusal.
- **Extensions still propagate.** They are committed, so they *are* canonical: edit one and the
  canonical render changes, the lock changes, and everyone gets it. That contrast is the whole
  design — committed things propagate, private things do not.
- **Nobody is ever red-gated into committing a personal value.** If an earlier version of this guide
  told you to commit `git.botEmail` so CI would stop complaining: it was wrong, and that advice is
  gone.

> [!IMPORTANT]
> **The one tautology: a render-affecting overlay means you must gitignore the render.** Not because
> a tool says so — because a *committed rendered file with your personal address inside it* **is**
> the propagation you were avoiding. The overlay cannot keep a value private if you check the
> compiled result of it into git. If you override a render-affecting key, you want
> [Posture 2b](#posture-2b-commit-the-lock-only): commit the lock, ignore the render, gate with
> `--allow-missing --verify-render`.

##### The local lock

Once your overlay feeds your render, the bytes on your disk are no longer the bytes the lock
records — so `render` writes a second, gitignored manifest of what *it actually wrote*:

```
.waffle/waffle.lock.json         committed   — the canonical render (everyone's is identical)
.waffle/waffle.local.lock.json   gitignored  — your render (only exists if your overlay changes a byte)
```

`doctor` and `list` compare your files against the **local** lock, so a hand-edit to a rendered
skill still fails locally, exactly as it always did — the integrity guarantee is not relaxed, it is
just measured against the render you actually have. `--verify-render` keeps using the **committed**
lock, because it is asking the other question: *does the committed config still produce the
committed lock?*

The file appears only when your overlay changes an output byte, and it is removed again the moment
that stops being true. An overlay holding only values the render never reads — a board id, a local
path — never creates one at all. **Gitignore it** (`--gitignore` does this for you); committing it
would push your machine's hashes into everyone else's `doctor`, which is the same propagation one
file over. `render` warns you if `.gitignore` doesn't cover it.

The same goes for every rendered file your overlay changed. `render`, `upgrade` and a local
`doctor` compare the two locks. They name each file whose hashes differ that git would still let
you commit, because it is tracked or not ignored (#614). This catches a new skill that a toolkit
release adds and that reads an overlay-fed key such as `git.cmd`. The fix is to gitignore those
paths (`render --gitignore` adds them) and set `doctor.flags: --allow-missing`
([Posture 2](#posture-2-commit-the-lock-ignore-a-subset-of-renders)), or to move to
[Posture 2b](#posture-2b-commit-the-lock-only). Without the flag, CI doctor fails `missing:` on
each path the committed lock still lists.

##### The one thing the overlay may not hold

A **`required:` key with no `default:`** cannot live *only* in your overlay. The canonical render
has to be buildable from committed inputs, and without that value it isn't. `render` says so, loudly,
and refuses — it does not silently substitute something:

```
.waffle/waffle.lock.json records the CANONICAL render — what .waffle/waffle.yaml +
.waffle/extensions/ produce on their own — and that render fails. …
Commit a value for each key below to .waffle/waffle.yaml — the overlay still overrides it
locally, for you alone.
```

Note what it asks for, and what it does not. Commit **a** value — a team address, a placeholder,
anything the project can render from. Your private one keeps overriding it, locally, for you alone.
This is not the old "commit your personal address" advice wearing a hat.

Most keys never hit this: `git.botEmail` is `required: false` with a default (`bot@wafflenet.io`),
so the canonical render simply uses the default and your overlay quietly wins on your own machine.

### The limits of tolerating absence

`--allow-missing` relaxes presence only up to a limit. Every lock-tracked file absent
fails the gate even with the flag, on the same reasoning that a missing lock does: a checkout
with no render **is** a repo that never rendered, and the flag exists to tolerate a *subset* of
absent files, not the whole set. A check that inspected nothing does not get to report success.
You get a named failure that tells you what to do instead:

```
every managed file (58/58) is absent — this check verified nothing; run `wafflestack render`,
or add `--verify-render` to verify by re-rendering the committed config against the lock
```

That is the escape hatch, and it is a principled one rather than a louder flag. The guard's rule
is *never pass having checked nothing*; `--verify-render` doesn't weaken it, it gives the check
something to do — **"I have no renders on purpose. Verify by rendering instead."** Which is
exactly [Posture 2b](#posture-2b-commit-the-lock-only).

Set flags through the `github-workflow` stack's `doctor.flags` config key, which the
shipped workflow interpolates into its run line. They compose:

```yaml
# .waffle/waffle.yaml
config:
  doctor:
    flags: --allow-missing                    # Posture 2 — some renders gitignored (beyond the overview docs)
    # flags: --verify-render                  # also catch a forgotten re-render
    # flags: --allow-missing --verify-render  # Posture 2b — the whole render gitignored
```

> **Every key here lives under `config:`.** That block is the only place the renderer reads
> project values from (`doctor.flags`, `doctor.toolkitRef`, and every other stack key). A
> top-level `doctor:` in `.waffle/waffle.yaml` is silently inert — the workflow renders with the
> stack defaults, so an armed flag never arms and a pin never pins.

---

## The postures

### Posture 1: commit the render + lock — the default, and probably your answer

Commit `.waffle/waffle.yaml`, the rendered output, and `.waffle/waffle.lock.json`. Leave
`doctor.flags` empty — or set `--verify-render`, which is the only thing that catches the
re-render someone forgot.

**Fits**: teams; any repo running agents in CI; anywhere you want the drift gate at full
strength; anyone who wants their agents' behavior visible in code review. **Costs**: diff
noise, generated-file merge conflicts, and the re-render-and-commit discipline on every
contributor.

> [!NOTE]
> **One thing this posture rules out: a render-affecting local overlay.** Committing the render
> means committing whatever your overlay put *inside* it — your personal `git.botEmail`, in plain
> text, in git. If you want a private override, you want [Posture 2b](#posture-2b-commit-the-lock-only)
> instead ([why](#your-private-overlay-stays-private--and-the-gate-still-works)). Committing a
> *public* bot address in `.waffle/waffle.yaml` — `bot@wafflenet.io`, or one on your own domain —
> is the ordinary answer here, and costs you nothing.

This is the default for a reason, and it is a stronger default for you than it is for the
toolkit's own repo — the loudest objection to committing a render (a duplicate copy of every
skill polluting search) simply does not apply to a consumer. Start here. Move off it only if
one of the costs above is actively hurting you.

### Posture 2: commit the lock, ignore a subset of renders

Commit the lock, and gitignore the parts of the render you do not want in the tree.

The usual consumer version of this: commit `.claude/`, but gitignore the generated `.waffle/`
overview docs — `CHEATSHEET.md`, `TEAM.md`, their branded HTML, `AVATARS.md`, `avatars/`, and
`waffle.reference.yaml`.
They are generated reading material, not agent behavior; nothing breaks if they are absent,
and they add diff noise on every render. **This version needs no flag**: `doctor` treats that
class as presence-optional — an absent one is a note, a present one is still hash-checked —
and `--gitignore` already adds `.waffle/avatars/` to the offered entries.

The other common case is rendering to a harness some of your team uses locally but the repo
does not need in git. Ignoring *that* kind of render is where `doctor.flags: --allow-missing`
comes in, so the deliberately-absent files do not red the build.

**Fits**: repos that want the render committed but not *all* of it. **Keeps**: the full drift
gate on everything you *did* commit — hand-edits still fail. **Costs**: absent files are now
invisible to CI, so a render that silently stops being produced will not be caught.

<sub>(The toolkit's own repo runs this posture too, for self-hosting reasons of its own — it
also ignores `.codex/`, `.agents/`, and a label-hook workflow it does not want armed.)</sub>

### Posture 2b: commit the lock only

Push Posture 2 to its limit — the ignored subset becomes *everything*. Gitignore the entire
render; commit `.waffle/waffle.yaml`, `.waffle/extensions/`, and `.waffle/waffle.lock.json`.
**Zero generated files in git — and the committed lock still proves your team is on the same
source.**

That second half is real, and it is what makes this a posture rather than a mistake.
**Render is deterministic**: the same toolkit version, `waffle.yaml`, and extensions produce
byte-identical output, so the lock's hashes are a genuine shared contract. It pins the toolkit
version, targets, stacks, includes, and the sha256 of every managed file. A teammate who
renders locally and runs `doctor` gets a true answer — hand-edit a rendered skill and it fails
with `modified: .claude/skills/…` and exit 1; a toolkit version skew surfaces as a note.

**What you actually buy: clean reviews.** No generated output in any diff, no merge conflicts
on rendered files, no re-render-and-commit tax on contributors. If your team's objection to
Posture 1 is *"I don't want generated files in my pull requests"* — this is the posture that
answers it, and it answers it without giving up the shared-source guarantee.

**Be clear-eyed that the pitch is narrower than it looks.** It is not "avoid the duplicate-copy
tax" — you never pay that tax (see the note above). It is *only* about keeping generated output
out of git and out of review. That is a genuine preference, held by real teams, and it is
enough to justify the posture. It is not enough to make this the default. Posture 1 is the
default; this is for a team that specifically does not want generated output in review.

#### The CI gate: two config lines

Pin the toolkit, then set both flags. That is the whole setup — the shipped `waffle-doctor.yml`
needs no editing and no ejecting:

```yaml
# .waffle/waffle.yaml
config:
  doctor:
    toolkitRef: github:dustinkeeton/wafflestack#v0.11.0   # pin FIRST — see below
    flags: --allow-missing --verify-render
```

Both keys go under `config:` — that is the only block the renderer reads project values from. A
top-level `doctor:` parses fine and does nothing at all.

The two flags do exactly opposite halves of the job, which is why the pair is the answer:

- **`--allow-missing`** — nothing is on disk to compare, and that is on purpose, so don't fail
  on the absences.
- **`--verify-render`** — *but check something anyway*: re-render the committed config into a
  temp dir and hold the result against the committed lock.

You get a real gate. A config change that was never re-rendered, or an edited extension, produces
a `stale render:` line and a red build. Without `--verify-render` the same run fails for a
different and much less useful reason (*"this check verified nothing"*), because a green build
that inspected nothing is worse than a red one — it looks like protection.

> [!IMPORTANT]
> **`--verify-render` never writes to your working tree**, which is what makes it trustworthy
> here. It renders to a scratch directory and compares against your **unmodified, committed**
> lock. Contrast that with the homemade version below, which mutates the checkout.

##### Pin `doctor.toolkitRef` *before* you arm `--verify-render`

This is the one flag that makes the **toolkit itself load-bearing**, and that changes what an
unpinned ref costs you. The plain drift check never reads the toolkit at all — it just hashes
your files against your lock — so a floating `doctor.toolkitRef` is merely untidy. But
`--verify-render` *re-renders your committed config*, using whatever toolkit `npx --yes <ref>`
just fetched. On an unpinned value (`github:dustinkeeton/wafflestack`, no `#tag`) that is
**whatever is on our default branch the moment your CI runs**. Since #461 the *default* is
pinned — `github:dustinkeeton/wafflestack#v<the version your lock records>` — so you only meet
this if you set the key unpinned yourself.

So: we ship any content change to a stack, and your next pull request goes red — for a change
nobody on your side made, on a PR that has nothing to do with it. Your CI is hostage to our
release cadence, and the red lands on an innocent bystander. Pin to a release tag and that
whole failure mode disappears; you take new toolkit content when *you* run `wafflestack upgrade`,
review the render diff, and commit the new lock with the bump.

Note what this is *not*. It is not a hole in the gate — the check still correctly catches your
own forgotten re-render, which is what it is for. And it is not an argument for floating "so I
notice upstream changes": you will notice them, at the worst possible moment, in the least
actionable place. Pin first, arm second.

##### `upgrade` moves the pin for you (#372)

The pin used to be the one thing `upgrade` left behind: it stamped the new version into the lock,
ran migrations, re-rendered — and never wrote `.waffle/waffle.yaml`. So a repo that did exactly
what this page says (pin, then arm) came out of an upgrade with a lock rendered by the **new**
toolkit and a CI job re-rendering with the **old** one. They disagree, and the next unrelated PR
goes red. Fixed: `upgrade` now rewrites a release-pinned `doctor.toolkitRef` / `waffle.toolkitRef`
to the toolkit that just rendered your lock — *before* the render, so the new ref lands in
`waffle-doctor.yml` and every `waffle-*` skill in the same run. The pin CI fetches is, by
construction, the pin the lock records.

It moves only a pin **you already chose**:

| your value | what `upgrade` does |
|---|---|
| `github:owner/repo#v0.11.0` | rewrites it to the toolkit that rendered |
| `github:owner/repo` (no tag) | nothing — floating is a choice, and pinning you silently would change what CI fetches |
| key absent | nothing — a pin is never introduced, and none is needed: both stack defaults already pin to the release that rendered your lock (`doctor.toolkitRef` since #461, `waffle.toolkitRef` since #469), so the re-render moves them |
| `#main`, `#<sha>` | nothing — left alone, and noted in the output |

A run that cannot prove it *is* a release (`--allow-unreleased`, a `dlx` install, a lookup that
could not answer) writes **no pin at all** and says so. A pin is a claim about what a remote
holds; a claim we cannot back is one we do not make.

**Upgrading past a pinned toolkit.** This is the normal path, not an edge case: since #469
`waffle.toolkitRef` defaults to a pin, so `npx --yes <pinned-ref> upgrade` runs the *old*
CLI, which can only render itself — it reports `already on toolkit X` and moves nothing. It does
know the answer, though: it prints `a newer toolkit release exists: vX.Y.Z` with the exact pinned
command to run. Run that, and the pins move from there. (`/waffle-upgrade` does this for you.)

#### The manual recipe (older toolkits, or if you'd rather see the render)

Before `--verify-render` existed, the way to gate this posture was to have CI render its own
files and diff the resulting lock against the committed one. It still works:

```yaml
- run: npx github:dustinkeeton/wafflestack#v0.11.0 render
- run: git diff --exit-code .waffle/waffle.lock.json
```

It has one genuine advantage worth knowing: rendering in CI leaves a real `.claude/skills/` in
the runner, so a CI-dispatched agent has something to read. If you dispatch agents in CI, you
want this **as well as** the doctor gate — but as a *setup step*, not as your drift check. As a
check it is strictly weaker: it mutates the checkout, it needs git, and it reports "the lock file
differs" rather than naming the drifted files.

> [!WARNING]
> **Whichever recipe you use, do not run `doctor` *after* `render` and call it a gate — that is
> a tautology.** `render` rewrites the lock, so `doctor` then compares the files against a lock
> derived from those very files. It cannot fail. Change an extension, never re-render, never
> commit the lock — render in CI, run plain doctor, and it reports `all managed files match the
> lock manifest`, exit 0. The unreviewed change sails straight through.
>
> This is precisely the trap `--verify-render` is built to avoid: it renders to a temp dir and
> compares against the lock **as committed**, which the render never touches. Run it *instead of*
> the in-place render, or before it — never after.

**Pin the toolkit ref to a tag here too** (`#v0.11.0`, not a floating branch) — same reason as
[above](#pin-doctortoolkitref-before-you-arm---verify-render), and it bites harder in this recipe
because CI renders in place. If it floats, an upstream toolkit change alters your agents'
behavior with no commit in your repo at all, and you meet it as a red build on an unrelated pull
request. Whoever fixes that red then has to actually read the diff rather than committing the new
lock to make it go away — and that temptation is the posture's second-order risk, a human one.
Pinning is what keeps you from having to rely on human discipline at the worst moment.

#### What it still does not buy back: reviewability

This is the durable cost, and rendering in CI does not fix it. **The compiled behavior of
your agents is never visible in the repo.** A change to an agent's actual instructions shows
up only as a changed hash in a JSON file. You can review the config that *implies* your
agents' behavior; you can never review the behavior itself in a pull request.

Note the irony: the very thing this posture buys you — no generated output in review — is the
thing it costs you. Clean diffs and reviewable agent behavior are the same trade seen from two
sides. If your agents are load-bearing enough that a reviewer should see what they were told
to do, commit the render (Posture 1 or 2) and accept the noise.

### Posture 3: ignore both — a purely local waffle

Gitignore the render *and* the lock. Nothing wafflestack generates enters git.

**Fits** one real case: you want agent tooling in **your own working copy** of a repo whose
team has not adopted wafflestack. You get your agents; your colleagues see an unchanged
repository. That is a legitimate and common thing to want.

> [!CAUTION]
> **Be honest about what this forfeits — it is everything.** No CI agents (nothing in the
> checkout for them to read). No teammate benefit. No drift gate: the CI `doctor` job
> **cannot run at all**, because the lock it needs is not in git. No flag rescues this. Not
> `--allow-missing` — a missing lock fails before it is even read. Not `--verify-render` — it
> checks a fresh render *against the lock*, and there is no lock to check it against. In this
> posture you are not running a relaxed gate, you are running no gate.

Everyone who wants the waffle must install the toolkit and run `render` themselves, and
nothing verifies that any two people are running the same thing.

**If you landed here because you just don't want generated files in git — you want
[Posture 2b](#posture-2b-commit-the-lock-only), not this one.** It keeps generated output out
of the tree *and* buys back the shared-source guarantee, for the price of committing one JSON
file. Posture 3 is for when the *repo itself* must stay unaware of wafflestack — not merely
uncluttered by it.

#### Posture 3 and worktrees

A new worktree or clone gets only committed files, so under Posture 3 it starts with no agents,
no config and no lock. `prepare-worktree` can't fill the gap: it reproduces the config and lock
in `HEAD`, and stops when they aren't there.

Use `--exclude` to keep the entire setup in `.git/info/exclude` instead of `.gitignore` — it is
local to the clone, shared by every linked worktree, and never pushed:

```sh
npx --yes "github:dustinkeeton/wafflestack#$TAG" setup --exclude
# edit .waffle/waffle.yaml, then:
npx --yes "github:dustinkeeton/wafflestack#$TAG" render --exclude
```

`render --exclude` (and `install --exclude`) writes literal, repository-root-anchored rules for
`.waffle/` and every untracked rendered path into `.git/info/exclude`, then re-checks Git to verify
that every local-only path is actually ignored (failing if a higher-priority `.gitignore` negation
like `!/.waffle/` leaves a file visible). It also refuses before writing if rendering would modify a
tracked file or newly hide a pre-existing, unignored `.claude/settings.json`. `setup --exclude`
emits a Posture 3 playbook that uses `--exclude` and skips commit steps.

To provision a new worktree under Posture 3, copy (or link just the config file)
`.waffle/waffle.yaml` from the main checkout or an external folder into the worktree and run
`wafflestack render --exclude --cwd "$PWD"` — each worktree gets its own real rendered files without
symlinking whole `.claude/` or `.agents/` directories.

If you want to version `.waffle/waffle.yaml` across machines without committing it to the code
repo, keep the config in a private folder of its own (for example, a private dotfiles or config
repo) and copy/link only `.waffle/waffle.yaml` into each checkout before running
`render --exclude`.

---

## Consequences at a glance

| | Posture 1<br>render + lock | Posture 2<br>lock + subset | Posture 2b<br>lock only | Posture 3<br>neither |
| --- | --- | --- | --- | --- |
| **CI `doctor` gate** | Full strength | Full on committed files | Full — by re-rendering, not by reading files | **Cannot run** |
| **What actually gates CI** | `doctor` | `doctor` | `doctor --verify-render` | *nothing* |
| **`doctor.flags`** | *(empty)*, or `--verify-render` | `--allow-missing` — or *(empty)* when only the `.waffle/` overview docs are ignored | `--allow-missing --verify-render` | n/a — no lock to check |
| **Hand-edits caught?** | Yes | Yes, on committed files | Yes, locally — CI has nothing to edit | No |
| **Forgotten re-render caught?** | Only with `--verify-render` | Only with `--verify-render` | Yes — that *is* the gate | No |
| **Who runs `render`** | Whoever edits a stack | Whoever edits a stack | Every person; CI reproduces it | Every person, always |
| **CI agents can read skills** | Yes | Yes, if committed | Only if CI also renders in place | **No** |
| **Fresh clone works** | Yes | Yes | No — render first | No — install + render first |
| **Agent behavior reviewable in a PR** | **Yes** | Partly | No — only a hash changes | No |
| **Generated files in your diffs** | Yes | Some | **None** | None |
| **Re-render-and-commit tax** | On every contributor | On every contributor | **None** | None |

---

## Always gitignore these, whichever posture you pick

Three entries are never a judgement call. `wafflestack install --gitignore` (or
`render --gitignore`) appends exactly these for you, idempotently, under a `# wafflestack`
marker — it preserves whatever is already in the file, and it never touches `.gitignore`
unasked.

- **`.waffle/waffle.local.yaml`** — the local overlay. Account-specific values (bot
  identities, board IDs) that must never be committed. Always emitted.
- **`.waffle/waffle.local.lock.json`** — [the local lock](#the-local-lock): the manifest of the
  render *your* machine wrote, which exists only if your overlay changes an output byte. It is
  account-specific for exactly the same reason the overlay is. Always emitted.
- **The configured `git.worktreesDir`** (default `.claude/worktrees/`) — throwaway working
  state. Emitted when an enabled stack declares the key.

`setup --gitignore` (alias `init`) seeds the first two plus `.waffle/avatars/`, since no stack is chosen yet; run
`install --gitignore` once a stack is enabled to pick up the worktrees directory.

---

## The one rule no posture changes

> **Never hand-edit a rendered file.** `render` overwrites it.

Whether the file is committed or ignored, tracked or untracked, gated or ungated — it is
output. Project-specific additions go in `.waffle/extensions/agents/<name>.md` or
`.waffle/extensions/skills/<name>.md`, which are appended to the rendered item and survive
every render. Project parameters go in `.waffle/waffle.yaml`.

Under Postures 1 and 2, `doctor` enforces this for you. Under Posture 2b, `--verify-render`
does — by rendering the truth and comparing it to what you committed. Under Posture 3, nothing
does.

Which is, in the end, the whole document in one line: **the lock is what buys you a
guarantee, and the render is what buys you a review.** Decide how much of each you need.
