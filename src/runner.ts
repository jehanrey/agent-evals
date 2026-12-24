import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { modelName, PiTimeout, startPi, type PiOptions } from "./pi.ts";
import { diff, instructionsHash, prepareWorkspace, snapshot, snapshotHash } from "./workspace.ts";

export type TrialOptions = {
  fixture: string;
  instructions: string | null;
  messages: string[];
  pi: PiOptions;
  outputDir?: string;
  expectedFixtureHash?: string;
};

type Pi = Awaited<ReturnType<typeof startPi>>;
export type Trial = Awaited<ReturnType<typeof runTrial>>["trial"];
export type Turn = Awaited<ReturnType<Pi["prompt"]>> & {
  message: string;
  changes: ReturnType<typeof diff>;
  durationMs: number;
};

export async function runTrial(options: TrialOptions) {
  const { fixture, instructions, messages, pi, outputDir = "runs" } = options;
  const directory = resolve(outputDir);
  await mkdir(directory, { recursive: true });
  const path = await mkdtemp(join(directory, "trial-"));
  const turns: Turn[] = [];
  const trace: unknown[][] = [];
  const trial = {
    startedAt: new Date().toISOString(),
    status: "failed" as "completed" | "failed" | "timed-out",
    error: undefined as string | undefined,
    environment: {
      version: "", model: modelName(pi), thinking: pi.thinking ?? "off",
      instructionsHash: instructionsHash(instructions), fixtureHash: "",
    },
    messages,
    turns,
  };

  try {
    await using workspace = await prepareWorkspace(resolve(fixture), instructions);
    let before = workspace.initial;
    trial.environment.fixtureHash = snapshotHash(before);
    if (options.expectedFixtureHash !== undefined && options.expectedFixtureHash !== trial.environment.fixtureHash) {
      throw new Error("Fixture changed during experiment");
    }
    await using agent = await startPi(workspace, pi);
    trial.environment.version = agent.version;

    for (const message of messages) {
      const started = performance.now();
      const events: unknown[] = [];
      trace.push(events);
      const reply = await agent.prompt(message, events);
      const durationMs = Math.round(performance.now() - started);
      const after = await snapshot(workspace.cwd);
      turns.push({ message, ...reply, durationMs, changes: diff(before, after) });
      before = after;
    }
    trial.status = "completed";
  } catch (error) {
    trial.error = error instanceof Error ? error.message : String(error);
    trial.status = error instanceof PiTimeout ? "timed-out" : "failed";
  }

  await writeFile(join(path, "events.jsonl"), trace.flatMap((events, i) =>
    events.map(event => JSON.stringify({ turn: i + 1, event }) + "\n")
  ).join(""));
  await writeFile(join(path, "trial.json"), JSON.stringify(trial, null, 2) + "\n");
  return { path, trial };
}
