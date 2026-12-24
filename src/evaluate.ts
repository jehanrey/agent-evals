import type { Trial } from "./runner.ts";
import type { Scenario } from "./scenario.ts";
import { diff, snapshot, snapshotHash } from "./workspace.ts";

type CheckResult =
  | { label: string; status: "passed" }
  | { label: string; status: "failed"; error: string };

// Validate the entire recording before running even the first check. An incompatible
// or incomplete recording is not evidence of a behavioral failure.
async function replay({ input }: Scenario, trial: Trial) {
  if (trial.status !== "completed") {
    throw new Error(`Trial ${trial.status}: ${trial.error ?? "incomplete recording"}`);
  }
  const { messages } = input;
  if (
    trial.turns.length !== messages.length ||
    trial.messages.length !== messages.length ||
    messages.some((user, i) => trial.messages[i] !== user || trial.turns[i]?.message !== user)
  ) {
    throw new Error("Recorded conversation does not match the scenario");
  }

  const initial = await snapshot(input.fixture);
  if (snapshotHash(initial) !== trial.environment.fixtureHash) {
    throw new Error("Fixture does not match the recording");
  }
  const files = new Map(initial);
  const turns = trial.turns.map((turn, i) => {
    for (const { path, before, after } of turn.changes) {
      if ((files.get(path) ?? null) !== before) {
        throw new Error(`Inconsistent change on turn ${i + 1}: ${path}`);
      }
      if (after === null) files.delete(path);
      else files.set(path, after);
    }
    return { ...turn, files: new Map(files) };
  });
  return { turns, files, changes: diff(initial, files) };
}

export async function evaluate(scenario: Scenario, trial: Trial) {
  const observation = await replay(scenario, trial);
  const checks: CheckResult[] = [];

  async function run(label: string, check: () => void | Promise<void>) {
    try {
      await check();
      checks.push({ label, status: "passed" });
    } catch (error) {
      checks.push({ label, status: "failed", error: error instanceof Error ? error.message : String(error) });
    }
  }

  for (const [i, turn] of observation.turns.entries()) {
    const check = scenario.turnChecks[i];
    if (check) await run(`Turn ${i + 1}`, () => check(structuredClone(turn)));
  }
  const { check } = scenario;
  if (check) await run("Scenario", () => check(structuredClone(observation)));

  const failed = checks.some(c => c.status === "failed");
  return {
    checks,
    automated: checks.length === 0 ? "no checks" : failed ? "failed" : "passed",
    intents: scenario.intents,
    pendingReview: scenario.review,
  };
}
