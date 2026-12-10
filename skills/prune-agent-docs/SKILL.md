---
name: prune-agent-docs
description: Audit unstructured agent-facing text (AGENTS.md, skills, rules, architecture/spec markdown), replace enforceable rules with code, types, lints, and tests, and run a blinded ablation eval to prove which text earns its context window. Use when auditing or pruning agent docs, running a docs ablation eval, or converting prose instructions into deterministic checks.
disable-model-invocation: true
---

# Prune Agent Docs

Most unstructured agent-facing text in a codebase is a liability: it drifts, bloats context, and can actively hurt model performance when prescriptive prose steers agents away from reading the code. Replace enforceable prose with executable checks, then empirically prove what remains earns its keep.

## 1. Inventory and classify

List every agent-facing doc, rule, and skill file (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/*`, `.agents/**`, internal architecture/spec markdown, module READMEs) with its byte size.

Classify every claim into one of three buckets:
- **Restates code or types** — delete.
- **Mechanically enforceable** — convert into a linter, type/compiler check, runtime guard, or test, then delete the prose.
- **Irreducible judgment call** — candidate to keep, only if concise and proven useful.

Before editing, confirm any untracked/WIP files to leave untouched and any legacy rules (e.g. "no unit tests") that need to be waived for this audit.

## 2. Prune and enforce

1. Implement deterministic checks first: formatting, lints, strict typechecking, asset/schema checks, runtime assertions, and unit tests.
2. Delete dead prose that restates code or is now enforced automatically.
3. Shrink root instructions to what automated checks cannot catch.
4. **Verify the full check command inside a fresh git worktree** before starting the eval. Catching gitignored virtualenvs, caches, or relative-path assumptions now prevents every eval replicate from hitting environment drift.

## 3. Run a blinded ablation eval

Before keeping any remaining instructions, docs, or skills, test them empirically:

1. **Tasks and unseen probes**: Pick 1–2 representative real tasks from the repo with an objective rubric. Write **unseen end-to-end behavioral probes** for each task before running replicates—do not rely solely on agent-written tests or existing checks (agents frequently pass their own tests while missing real integration bugs).
2. **Pre-registered prune rule**: Commit to a decision threshold before running (e.g., drop the larger text set unless its median score beats the smaller set by at least 2.0 points on a 20-point scale).
3. **Clean condition commits**: Create isolated commits/branches that differ **only** in the text under test:
   - **A**: full current instructions/docs/skills
   - **B**: domain-only instructions
   - **C**: minimal root instructions only (0 skills or extra docs)
4. **Replicates in waves**: Run 3 fresh isolated replicates per condition in separate worktrees (9 runs per task). Run **one condition wave at a time** rather than launching all replicates concurrently so rate/quota limits do not abort mid-eval.
5. **Transcript and cost audit**: Record for every run:
   - Which doc/skill files were actually opened vs. passively injected in the system prompt (flag any leak).
   - Token usage (fresh input, cached input, output), total turns, and **turn-to-first-edit** (tests whether docs actually shorten exploration).
6. **Blinded grading**: Strip branch names, commit SHAs, worktree paths, and agent summaries. Grade blinded diffs and built artifacts using a **separate judge model** (ideally cross-provider) combined with the automated unseen probe results.

## 4. Report, prune, and finalize

Present a concise report containing:
- **Scorecard** by condition and task (median/mean quality score, unseen probe pass rate, tokens, turns, turn-to-first-edit).
- **Zero-use files**: docs or skills opened in 0 replicates.
- **Help vs. harm**: concrete cases where extra prose improved outcomes or steered agents into bugs/over-engineering.

Then apply the results:
1. **Delete** every doc, skill, or rule set that fails the pre-registered prune rule.
2. **Encode recurring failure modes** observed across replicates into tests, lints, or code fixes—not new prose.
3. **Evidence-backed minimal restore**: review the blinded judge's recurring *non-enforceable* misses across runs and keep only the tiny set of concise guidelines (typically 3–6 bullets) directly tied to observed failures, rather than guessing upfront.
4. Clean up temporary eval branches/worktrees and re-run the full check suite on the final state.
