import { join } from "node:path";
import { runExperiment, type Plan } from "./experiment.ts";
import { modelName } from "./pi.ts";

function printPlan(plan: Plan) {
  console.log(`Experiment: ${plan.name}`);
  console.log(`Scenarios: ${plan.scenarios.length} · Variants: ${plan.variants.length} · Repetitions: ${plan.repetitions}`);
  console.log(`${plan.trials.length} trials (limit ${plan.maxTrials}), ${plan.userMessages} user messages`);
  console.log(`Tools: ${plan.tools.join(", ")}`);
  for (const { name, pi, instructions } of plan.variants) {
    const mode = pi.localPort === undefined ? "live" : `localhost:${pi.localPort}`;
    console.log(`  ${name}: ${modelName(pi)} (${pi.thinking}, ${mode}, ${pi.timeoutMs} ms/turn) — ${instructions ?? "(none)"}`);
  }
  console.log("Execution order:");
  for (const [index, slot] of plan.trials.entries()) {
    console.log(`  ${index + 1}. Round ${slot.repetition} · ${slot.scenario} · ${slot.variant}`);
  }
  console.log("Model requests and cost depend on the agent's actions.");
}

async function main([command, name, ...flags]: string[]) {
  const live = flags.length === 1 && flags[0] === "--live";
  if (!name || !/^[a-z0-9-]+$/.test(name) || (flags.length && !(command === "run" && live))) {
    throw new Error("Usage: pnpm plan <name> | pnpm experiment <name> [--live]");
  }
  const { default: plan }: { default: Plan } = await import(`../experiments/${name}.ts`);
  printPlan(plan);
  if (command !== "run") return;

  const { path, manifest } = await runExperiment(plan, {
    live,
    onTrial(entry, index) {
      console.log(`[${index + 1}/${plan.trials.length}] ${entry.status}: ${entry.directory}`);
    },
  });
  console.log(`Manifest: ${join(path, "experiment.json")}`);
  const failure = manifest.trials.find(t => t.status !== "completed");
  if (failure) throw new Error(`Experiment stopped: ${failure.status}. See ${failure.directory}/trial.json`);
}

await main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 2;
});
