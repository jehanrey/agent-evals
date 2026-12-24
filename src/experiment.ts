import { mkdir, mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { trialTools, turnTimeout, validatePiOptions, type PiOptions } from "./pi.ts";
import { runTrial, type Trial } from "./runner.ts";
import type { Scenario } from "./scenario.ts";
import { instructionsHash, snapshot, snapshotHash } from "./workspace.ts";

type Definition = {
  name: string;
  scenarios: Scenario[];
  repetitions: number;
  defaults: PiOptions;
  variants: Record<string, Partial<PiOptions> & { instructions: string | null }>;
  maxTrials?: number;
};

type Slot = { repetition: number; scenario: string; variant: string };

// The reporter needs the original checks, including scenarios defined inline.
// Only the fixture and user messages go into recordings.
export function experiment({ name, scenarios, repetitions, defaults, variants, maxTrials = 30 }: Definition) {
  if (!Number.isSafeInteger(repetitions) || repetitions < 1) throw new Error("Expected positive integer repetitions");
  if (!Number.isSafeInteger(maxTrials) || maxTrials < 1) throw new Error("Expected positive integer maxTrials");
  if (!scenarios.length || !Object.keys(variants).length) throw new Error("Expected at least one scenario and variant");
  if (new Set(scenarios.map(s => s.name)).size !== scenarios.length) throw new Error("Duplicate scenario name");

  const configurations = Object.entries(variants).map(([variant, { instructions, ...overrides }]) => {
    if (!variant.trim() || (instructions !== null && !instructions.trim())) {
      throw new Error("Each variant needs a name and instructions path or null");
    }
    const options = { ...defaults, ...overrides };
    validatePiOptions(options);
    const pi = { ...options, thinking: options.thinking ?? "off", timeoutMs: turnTimeout(options) };
    return { name: variant, instructions, pi };
  });
  const count = repetitions * scenarios.length * configurations.length;
  if (count > maxTrials) throw new Error(`${count} trials exceeds maxTrials (${maxTrials})`);

  const trials: Slot[] = [];
  let userMessages = 0;
  for (let repetition = 1; repetition <= repetitions; repetition++) {
    // Rotate the starting variant each round: AB, BA or ABC, BCA, CAB.
    const offset = (repetition - 1) % configurations.length;
    const order = [...configurations.slice(offset), ...configurations.slice(0, offset)];
    for (const scenario of scenarios) {
      for (const variant of order) {
        trials.push({ repetition, scenario: scenario.name, variant: variant.name });
        userMessages += scenario.input.messages.length;
      }
    }
  }
  return {
    name, repetitions, maxTrials, trials, userMessages, tools: trialTools,
    scenarios: scenarios.map(({ name, input }) => ({ name, ...input })),
    variants: configurations,
    definitions: scenarios,
  };
}

export type Plan = ReturnType<typeof experiment>;
type Entry = Slot & { status: Trial["status"] | "not-run"; directory?: string };
type RunOptions = {
  live?: boolean;
  outputDir?: string;
  onTrial?: (entry: Readonly<Entry>, index: number) => void;
};

export type Manifest = Awaited<ReturnType<typeof runExperiment>>["manifest"];

export async function runExperiment(
  { definitions: _, ...plan }: Plan,
  { live = false, outputDir = "runs", onTrial }: RunOptions = {},
) {
  if (!live && plan.variants.some(v => v.pi.localPort === undefined)) {
    throw new Error("Live experiment requires explicit approval (--live)");
  }

  // Resolve all inputs before spending quota. Reuse the same instruction text
  // across repetitions and reject fixture drift before prompting Pi.
  const instructions = new Map<string, string | null>();
  for (const variant of plan.variants) {
    instructions.set(variant.name, variant.instructions === null ? null : await readFile(variant.instructions, "utf8"));
  }
  const scenarios = await Promise.all(plan.scenarios.map(async scenario => ({
    ...scenario, fixtureHash: snapshotHash(await snapshot(scenario.fixture)),
  })));
  const variants = plan.variants.map(variant => ({
    ...variant, instructionsHash: instructionsHash(instructions.get(variant.name)!),
  }));

  await mkdir(outputDir, { recursive: true });
  const path = await mkdtemp(join(resolve(outputDir), "experiment-"));
  const trials: Entry[] = plan.trials.map(slot => ({ ...slot, status: "not-run" }));
  const manifest = { ...plan, startedAt: new Date().toISOString(), scenarios, variants, trials };
  async function save() {
    const temp = join(path, "experiment.json.tmp");
    await writeFile(temp, JSON.stringify(manifest, null, 2) + "\n");
    await rename(temp, join(path, "experiment.json"));
  }

  await save();
  for (const [index, entry] of trials.entries()) {
    const scenario = scenarios.find(s => s.name === entry.scenario)!;
    const variant = variants.find(v => v.name === entry.variant)!;
    const result = await runTrial({
      fixture: scenario.fixture, expectedFixtureHash: scenario.fixtureHash, messages: scenario.messages,
      instructions: instructions.get(variant.name)!, pi: variant.pi, outputDir: path,
    });
    entry.status = result.trial.status;
    entry.directory = basename(result.path);
    await save();
    onTrial?.(entry, index);
    // A failed provider or timeout shouldn't consume the rest of the budget.
    if (entry.status !== "completed") break;
  }
  return { path, manifest };
}
