import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { evaluate } from "./evaluate.ts";
import type { Manifest, Plan } from "./experiment.ts";
import { modelName } from "./pi.ts";
import type { Trial } from "./runner.ts";
import type { Scenario } from "./scenario.ts";

type Slot = Manifest["trials"][number];
type Variant = Manifest["variants"][number];
type Evaluation = Awaited<ReturnType<typeof evaluate>>;
export type Result = {
  repetition: number;
  path?: string;
  error?: string;
} & (
  | { status: "completed"; trial: Trial; evaluation: Evaluation }
  | { status: "unavailable" | "not-run" | "failed" | "timed-out" }
);

// A report uses today's checks, but its configurations must come from the
// recordings. Never infer variant identity from the current experiment defaults.
async function replaySlot(root: string, slot: Slot, variant: Variant, scenario: Scenario, fixtureHash: string): Promise<Result> {
  const { repetition, directory, status } = slot;
  if (status === "not-run") return { repetition, status };
  if (!directory || !/^trial-[\w-]+$/.test(directory)) {
    return { repetition, status: "unavailable", error: "Missing or invalid trial directory" };
  }
  const path = join(root, directory);
  try {
    const trial: Trial = JSON.parse(await readFile(join(path, "trial.json"), "utf8"));
    const env = trial.environment;
    if (trial.status !== status || env.instructionsHash !== variant.instructionsHash ||
        env.model !== modelName(variant.pi) || env.thinking !== variant.pi.thinking) {
      throw new Error("Trial configuration or status differs from the manifest");
    }
    if (status === "failed" || status === "timed-out") return { repetition, status, path, error: trial.error };
    if (env.fixtureHash !== fixtureHash) throw new Error("Trial fixture differs from the manifest");
    if (trial.turns.some(t => typeof t.response !== "string" || !Array.isArray(t.tools) || !Array.isArray(t.changes))) {
      throw new Error("Incomplete turn evidence");
    }
    return { repetition, status, path, trial, evaluation: await evaluate(scenario, trial) };
  } catch (error) {
    return { repetition, path, status: "unavailable", error: error instanceof Error ? error.message : String(error) };
  }
}

function validateSchedule(manifest: Manifest, plan: Plan) {
  if (manifest.name !== plan.name || manifest.scenarios.length !== plan.scenarios.length ||
      !plan.scenarios.every(s => manifest.scenarios.some(recorded => recorded.name === s.name &&
        recorded.fixture === s.fixture && isDeepStrictEqual(recorded.messages, s.messages)))) {
    throw new Error("Recorded scenarios do not match this experiment's names, fixtures and prompts");
  }
  const names = new Set(manifest.variants.map(v => v.name));
  if (manifest.variants.some(v => !v.instructionsHash)) throw new Error("Missing instructions hash");
  const size = manifest.scenarios.length * names.size * manifest.repetitions;
  if (!names.size || names.size !== manifest.variants.length || !Number.isSafeInteger(manifest.repetitions) ||
      manifest.repetitions < 1 || manifest.trials.length !== size) throw new Error("Invalid experiment schedule");

  const slots = new Set<string>();
  const directories = new Set<string>();
  for (const slot of manifest.trials) {
    const key = JSON.stringify([slot.scenario, slot.variant, slot.repetition]);
    if (!names.has(slot.variant) || !manifest.scenarios.some(s => s.name === slot.scenario) ||
        !Number.isInteger(slot.repetition) || slot.repetition < 1 || slot.repetition > manifest.repetitions ||
        slots.has(key) || (slot.directory && directories.has(slot.directory))) {
      throw new Error("Invalid or duplicate trial in schedule");
    }
    slots.add(key);
    if (slot.directory) directories.add(slot.directory);
  }
}

type Group = { scenario: string; run: number; variant: string; results: Result[] };
export type Report = Awaited<ReturnType<typeof compare>>;

export async function compare(plan: Plan, directories: string[]) {
  if (!directories.length) throw new Error("Expected at least one recorded experiment");
  const roots = await Promise.all(directories.map(dir => realpath(dir)));
  if (new Set(roots).size !== roots.length) throw new Error("Duplicate experiment directory");
  const runs = await Promise.all(directories.map(async root => {
    const manifest: Manifest = JSON.parse(await readFile(join(root, "experiment.json"), "utf8"));
    validateSchedule(manifest, plan);
    return { root, manifest };
  }));

  const groups: Group[] = [];
  for (const scenario of plan.definitions) {
    for (const [index, { root, manifest }] of runs.entries()) {
      const { fixtureHash } = manifest.scenarios.find(s => s.name === scenario.name)!;
      for (const variant of manifest.variants) {
        const results: Result[] = [];
        for (const slot of manifest.trials) {
          if (slot.scenario !== scenario.name || slot.variant !== variant.name) continue;
          results.push(await replaySlot(root, slot, variant, scenario, fixtureHash));
        }
        groups.push({ scenario: scenario.name, run: index + 1, variant: variant.name, results });
      }
    }
  }
  return { name: plan.name, runs, groups };
}
