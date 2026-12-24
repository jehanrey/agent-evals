import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { evaluate } from "./evaluate.ts";
import { thinkingLevels } from "./pi.ts";
import { runTrial } from "./runner.ts";
import type { Scenario } from "./scenario.ts";

export async function report(scenario: Scenario, directory: string) {
  const trial = JSON.parse(await readFile(join(directory, "trial.json"), "utf8"));
  const result = await evaluate(scenario, trial);
  console.log(`\n${scenario.name} — ${directory}`);
  for (const check of result.checks) {
    console.log(check.status === "passed"
      ? `  PASS  ${check.label}`
      : `  FAIL  ${check.label}: ${check.error}`);
  }
  console.log(`Automated: ${result.automated}`);
  console.log("Stated intent (not scored):");
  result.intents.forEach((intent, i) => console.log(`  Turn ${i + 1}: ${intent}`));
  if (result.pendingReview.length) {
    console.log("Pending human review:");
    for (const question of result.pendingReview) console.log(`  - ${question}`);
  }
  return result;
}

async function main([command, name, ...args]: string[]) {
  const live = command === "live";
  const usage = live
    ? "Usage: pnpm live <scenario-name> <provider/model> <instructions-file> [thinking]"
    : "Usage: pnpm evaluate <scenario-name> <trial-directory> [...]";
  if (!name || !/^[a-z0-9-]+$/.test(name) || !args.length) throw new Error(usage);
  const { default: scenario }: { default: Scenario } = await import(`../scenarios/${name}.ts`);
  if (!scenario) throw new Error(`Missing default scenario export: ${name}`);

  if (live) {
    const [model, file, level = "off"] = args;
    const thinking = thinkingLevels.find(value => value === level);
    if (!model || !file || args.length > 3) throw new Error(usage);
    if (!thinking) throw new Error(`Expected thinking level: ${thinkingLevels.join(", ")}`);
    const instructions = await readFile(file, "utf8");
    console.log(`Live trial: ${name} — ${model} (${thinking}), ${scenario.input.messages.length} turns`);
    const { trial, path } = await runTrial({ ...scenario.input, instructions, pi: { model, thinking } });
    console.log(`${trial.status}: ${path}`);
    if (trial.status !== "completed") throw new Error(trial.error);
    console.log(`Evaluate: pnpm evaluate ${name} "${path}"`);
    return;
  }

  for (const directory of args) {
    try {
      const result = await report(scenario, directory);
      if (result.automated === "failed") process.exitCode ||= 1;
    } catch (error) {
      console.error(`${directory} — not evaluated:`, error instanceof Error ? error.message : error);
      process.exitCode = 2;
    }
  }
}

if (import.meta.main) {
  await main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
