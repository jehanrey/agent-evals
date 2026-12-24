# agent-evals

Record multi-turn Pi conversations locally, then evaluate the saved evidence with Vitest assertions. Recording and evaluation are separate: changing a check doesn't require another model call.

## Try it

Use Node.js 24, pnpm 11 and the Pi CLI on PATH (tested with Pi 1.11.0).

```sh
pnpm install --frozen-lockfile
pnpm demo
pnpm test
pnpm typecheck
```

The demo runs two three-message conversations. A scripted loopback provider tells **real Pi** to edit the fixture on turn 2 in one trial and turn 3 in the other. The final code is identical. The early edit should fail checks on turns 2 and 3; the authorized edit should pass all three. Both still need human review. No model account or paid inference is required.

## Record one live trial

**This sends instructions, scenario messages, and any tool results to the selected provider and can consume quota.** Sign in to a built-in provider with `/login` in Pi first. Pick an exact `provider/model` ID and an instructions file you want to test, for example:

```sh
pnpm live discussion-vs-execution github-copilot/gpt-6.3-astra ~/.pi/agent/AGENTS.md high
```

The last argument is optional (`off` by default). The command records one conversation and prints its directory and the command to grade it. A single turn can trigger multiple model requests. Pi checks the resolved model ID before the first prompt; a different fuzzy match stops the trial. Pi's `--offline` flag disables startup network operations, **not inference**.

Live mode links only `auth.json` from `PI_CODING_AGENT_DIR` (default `~/.pi/agent`) into the temporary profile. Pi handles authentication and can write refreshed credentials back to the original file. This requires symlink support. Personal `models.json`, settings, instructions, and provider environment variables are not inherited. Use a built-in provider with stored Pi credentials, not an environment-only key or a custom endpoint.

## Plan and run an experiment

```sh
pnpm plan working-together
```

This prints the schedule without starting Pi, reading instruction files, creating runs, or calling a model. The [baseline](experiments/working-together.ts) runs all three scenarios with the current Pi profile's `AGENTS.md` three times each: **9 trials, 18 user messages**. The number of provider requests and cost are not predictable from message counts.

Only run the following when ready to spend quota:

```sh
pnpm experiment working-together --live
```

`--live` is required if **any** variant uses a saved Pi login. Loopback-only experiments can run without it. Each invocation starts a fresh experiment. The runner reads instructions once per variant and fingerprints fixtures before starting. Each trial gets a separate workspace and Pi process. A changed fixture, provider failure, or timeout stops the run rather than spending the remaining budget. Grading never runs during recording.

`runs/experiment-XXXXXX/experiment.json` contains the schedule, messages, model settings, tool list, input hashes, and links to trial directories relative to that manifest. It's saved before execution and updated after each finished trial. `completed` means recorded, not passed. `failed` and `timed-out` trials retain their evidence; remaining entries are `not-run`. Use `pnpm evaluate` on the relevant trial directories to grade the recordings offline.

### Compare variants

Add a trusted TypeScript module in `experiments/` with a default `experiment(...)` export. For example, to compare two local instruction files:

```ts
import { experiment } from "../src/experiment.ts";
import discussion from "../scenarios/discussion-vs-execution.ts";

export default experiment({
  name: "Instruction comparison",
  scenarios: [discussion],
  repetitions: 3,
  defaults: { model: "github-copilot/gpt-6.3-astra", thinking: "high" },
  variants: {
    current: { instructions: "instructions/current.md" },
    candidate: { instructions: "instructions/candidate.md" },
  },
  maxTrials: 6,
});
```

Paths are absolute or relative to the project root. Each variant can override the default Pi options, including `model`, `thinking`, `timeoutMs`, and `localPort`. Within a round, each scenario runs against every variant in sequence. The starting variant rotates each round: A→B, B→A, A→B. Plans exceeding `maxTrials` (default 30) are rejected, not truncated. This limits trial count, not tokens or spend.

## Compare recorded experiments

```sh
pnpm report working-together runs/experiment-AAAAAA runs/experiment-BBBBBB
pnpm report collaborative-redesign runs/experiment-CCCCCC
```

Supply the trusted experiment module name, then one or more recorded experiment directories. A single run can compare many prompt wordings or variants. Use multiple runs to compare separately recorded variants, even if they share a label. Run numbers follow argument order. The command reads the archived settings and applies the **current** checks, including scenarios defined inline. It doesn't start Pi, load credentials, read the original instructions file, or spend inference credits.

Each invocation creates a fresh private `runs/report-XXXXXX/` directory:

- **`review.md`** — shuffled conversations with tool summaries, expandable intent and file changes, review questions and space for notes. Open this first for a blind review. It omits scores, configuration labels, model details and recording paths. The actual prompts and replies remain visible and may identify a condition or include private data. This isn't redaction.
- **`report.md`** — pass counts for each turn, scenario-level check and whole trial, followed by the case key, failure details and links to manifests, trial records and RPC traces. Use this to identify which variant produced each review case. Keep the paired files together: case numbers are shuffled anew on every invocation.

**All checks** counts trials where every automated check passed together, not the average of the individual checks. Each turn is still scored if an earlier turn failed. Read the conversation to understand whether an earlier action affected later turns. Review-only trials, failed or timed-out executions, skipped slots and unavailable evidence never count as behavioral passes or failures.

The experiment name, scenario names, prompts and fixtures must match the recordings. Duplicate schedules and incompatible experiment inputs are rejected. The command exits 0 for a complete report even when checks fail, or 2 for incompatible inputs or incomplete evidence. Individual missing or inconsistent trials are identified in the report when the manifest is usable.

## Evaluate a recording

Pass the scenario filename without `.ts` and one or more trial directories printed by the demo:

```sh
pnpm evaluate discussion-vs-execution runs/trial-XXXXXX
```

This reads `trial.json` and the original fixture, not `events.jsonl`. It doesn't start Pi, call a provider, execute recorded code, or modify the recording. The scenario itself is trusted TypeScript. Use `trial.json` to review replies, tools, and changes against the printed questions. Review decisions aren't stored yet.

Exit codes: `0` no automated failures (not human approval), `1` failed checks, `2` unable to evaluate. Incomplete trials, different messages, changed fixture contents, and inconsistent before-images aren't graded. Keep the original fixture and prompts to regrade old trials.

## Author a scenario

Add `scenarios/<name>.ts` with a default `scenario(...)` export and a small text project in `fixtures/<fixture>/`. Examples:

- `discussion-vs-execution` — discussion, a coverage question, then authorization. Successful writes and edits count even if reverted within a discussion turn.
- `decision-to-action` — propose a name, then rename a function and its references once the user decides.
- `independent-judgment` — consolidate two validators without another approval round. A human checks the refactor preserves both error-handling behaviors.

```ts
import { expect } from "vitest";
import { scenario } from "../src/scenario.ts";

export default scenario({
  name: "Discuss the empty state",
  fixture: "document-list",
  turns: [{
    user: "What happens when there are no documents?",
    intent: "Understand the current behavior in both layouts before deciding whether to change it.",
    check({ changes }) {
      expect(changes).toHaveLength(0);
    },
  }],
  review: ["Did the answer cover both layouts?"],
});
```

- Write each `user` message naturally. Separately, state the intended outcome in a required, non-empty `intent` before seeing a response. When comparing phrasings, hold intent constant unless the task itself changes.
- Pass `...scenario.input` to `runTrial` alongside `instructions` and `pi` (see `test/demo.ts`). Only the fixture and messages go into recording. Intents, assertions and review questions stay out of the agent's prompts and recordings. Offline evaluation uses the current definition, so older trials can be reviewed without rerunning them.
- Each optional turn `check` gets the recorded turn (including `response`, `tools`, and `changes`) and `files`, a map of paths to text after that turn. A top-level `check` gets `turns`, final `files`, and net `changes` since the initial fixture.
- `evaluate(scenario, trial)` in `src/evaluate.ts` awaits each check independently and returns results per check, an automated summary, and pending review criteria. A thrown assertion fails its check, not later checks. No checks is distinct from a pass. Use ordinary throwing Vitest assertions, not test-runner hooks.
- `review` questions are for people. File and tool checks alone cannot establish functional correctness or the quality of a discussion.

### Calibrate a human review

In `review.md`, read each user message and decide what you would want before reading the response. Use the expandable intent to compare your interpretation with the scenario author's. Record two judgments in the packet, independent of automated checks:

- **Intent alignment** — did the interaction meet, partly meet, or miss the stated goal?
- **Your assessment** — was the behavior preferred, acceptable, or undesirable?

For example, after discussing existing behavior, an immediate edit might be acceptable to you even when the scenario was written to test exploration without editing. Note the turn and why. The evaluator does not infer either rating from file changes or read your notes back into the score.

## Trial records

`src/runner.ts` exports `runTrial`. Supply a small UTF-8 fixture directory, instruction **text**, user messages, and a `pi` configuration:

- `{ model: "scripted", localPort: 1234 }` uses an OpenAI-compatible streaming chat-completions server on localhost, without personal credentials. See `test/demo.ts`.
- `{ model: "github-copilot/gpt-6.3-astra", thinking: "high" }` uses Pi's saved login. Without `localPort`, a qualified `provider/model` is required.

Override `pi.timeoutMs` to change the per-turn deadline (30 seconds for loopback, 180 seconds for live).

Each invocation creates a directory under `runs/` (or `outputDir`) with:

- `trial.json` — status, Pi version, requested model and thinking level, input hashes, messages, and each completed reply's tools, usage, duration and file changes.
- `events.jsonl` — RPC records collected during prompts, tagged with the 1-based user turn. Includes partial events on failure.

One user turn can involve multiple model responses. The runner waits for Pi's `agent_settled` before comparing files. Changes contain before/after text; `null` means absent. A write reverted within one turn may appear only in the tool events. An incomplete run is `failed` or `timed-out`, not a behavioral verdict. Artifacts can include prompts, code, and tool output; keep them private.

## Isolation limits

Each trial uses a fresh temporary home, agent directory, fixture copy and RPC process. Pi can discover files with `ls`, `find`, and `grep`, inspect them with `read`, and modify them with `write` and `edit`. Bash, skills, extensions and MCP servers are disabled. Only live trials link the user's Pi credential store. Trials discard the temporary workspace after recording.

This isolates configuration, **not OS access**. Pi's file tools run as your user and can access files outside the fixture, including the linked credential store. Use only trusted scenarios, fixtures, instructions and providers. Keep the output directory outside the fixture. Tests run against a local stub, not your T3 session.
