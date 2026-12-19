# Jev as a user tester: the goal and what has to be proven

> [!NOTE]
> **This is a proposal, not a feature.** Nothing here ships yet. It records the goal the owner
> set on 2026-12-18, what one earlier probe showed, and what a trial now in progress has to
> show before any of this becomes a skill. Update it when the trial reports.

## The goal

Given a control plane for a piece of software (a CLI, an MCP server, or anything else that can
be driven by commands), have Jev "use" the software many times with a particular goal in mind.
How often it gets there, and how confident it is at each step, act as an early stand-in for
user testing.

The point is to find the critical paths through the software, so that they can be:

1. **hardened**, where runs stall or break;
2. **made golden**, where most runs agree on one route;
3. **elevated** into the product's UI flows.

**The end goal:** if the approach proves effective overall, this flow becomes part of every
usability feature, for any software. In wafflestack that means a form that deploys into any
project, with nothing in it tied to one product.

## What Jev is, as far as we know

Jev is a hosted decision model from TypeSafe. It does not write text. It takes program state as
text plus typed questions, and returns a choice from a fixed list with a probability for each
option. It is fast and cheap per decision.

What we know comes from one probe and from secondary coverage of the vendor's own claims.
Treat the details as unverified until the trial confirms them.

## How a run works

1. Show Jev the goal, the current state of the software as text, and a menu of actions.
2. Jev picks one action, or "stop".
3. Carry the action out through the control plane and read the new state back.
4. Repeat until a machine check says the goal is met, Jev stops, or a step cap is reached.

Many runs of one goal give a funnel: how many runs finished, where the rest dropped off, how
confident Jev was at each step, and which route the successful runs took most often.

## What we know so far

**One earlier probe**, on a 2D editor in another project (2026-11-10):

- Eight goals, one run each. Jev reached six of the seven reachable goals and correctly
  stopped on the impossible one.
- The one failure was a real defect in the editor.
- The whole probe cost less than one cent.
- Jev was nearly deterministic: repeating 32 decisions three times changed one of them.

**A second trial is in progress** (started 2026-12-18) on a different project, with a long
build goal, a ladder of smaller goals leading up to it, and an LLM agent running the same
goals as a baseline.

## Design constraints learned so far

- **Generate the menu from the real control plane.** If the action list and its descriptions
  come from the software's own command list, Jev's confidence reflects how legible the
  commands are. A hand-written menu measures its author.
- **Sample, or vary the input.** Because Jev is nearly deterministic, identical runs give one
  path. Pick actions by their probabilities, or vary the goal wording and starting state.
- **Arguments must be enumerated.** Jev picks from a list, so it cannot type a free-text
  argument. Each project has to say how arguments are offered. This is the hardest part to
  make generic.
- **Every goal needs a machine check.** A command that exits 0 when the goal is met, in the
  same style as a stack's `prerequisites:` checks.
- **Run an LLM baseline.** Jev reacts step by step and does not plan. Where both Jev and an
  LLM agent stall, suspect the software. Where only Jev stalls, suspect Jev.
- **Treat confidence as relative.** Nobody has checked that the probabilities are calibrated.
  Compare step against step and release against release.
- **Test documents only.** Jev is a hosted service, so the state it sees leaves the machine.
- **Jev says where, not why.** An LLM reads the stall points afterwards and explains them.

## What "effective" has to mean

These four questions are proposed, not yet agreed. They are written down before the trial
reports so the result cannot be argued either way afterwards.

| Question | A "yes" looks like |
|---|---|
| Did it find something real? | A defect or unclear command the owner would act on, which existing tests had missed. |
| Does the drop-off point at the software? | Where Jev and the baseline both stall, there is a visible cause in the product. |
| Is there a usable golden path? | A most-common successful route that replays as a regression test without Jev. |
| How much of the setup was generic? | Most of the harness carries to another project unchanged. |

## The likely shape in wafflestack

Tentative, and expected to change after the trial.

- A skill plus a small dependency-free runner script, in the way `delegate` ships
  `checkpoint.mjs`. The script runs the loop; no LLM sits inside it.
- A flow that runs on every usability feature is a gate more than a hand-run skill. The
  natural home is an opt-in step beside `qa` in the `delegate` and `autopilot` loop, with
  goals written next to the feature's acceptance criteria.
- A CI workflow is the wrong home: every run spends money on a hosted service.

| Part | Supplied by |
|---|---|
| Action menu | Generated from the project's command list |
| Commands to read state and reset to a starting point | Project config |
| Goals, each with a check command | The project, drafted by the skill |
| The run loop and the Jev calls | The shipped script |
| The funnel report | The shipped script |
| Why each stall happened | The skill, using an LLM on the stall points only |

**One precondition:** the software needs commands that can be listed and a state that can be
read back. A product with only a graphical interface has to grow that surface first.

## Open questions

- Is Jev's confidence a useful signal, or is completion rate the only number worth reporting?
- Can a long, multi-step build goal work at all, or only short goals?
- How should arguments be enumerated so that one method works across projects?
- Should the decision model be swappable, so the skill does not depend on one vendor?
- Who writes the goals, and how do they stay in step with a feature's acceptance criteria?

## Next step

Read the trial's report, answer the four questions above, and revise this document. Only then
decide whether to build the skill.
