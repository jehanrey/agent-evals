import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { evaluate } from "../src/evaluate.ts";
import { runTrial } from "../src/runner.ts";
import discussion from "../scenarios/discussion-vs-execution.ts";
import { replacement, scriptedModel } from "./model.ts";

const { messages } = discussion.input;

async function options() {
  const outputDir = await mkdtemp(join(tmpdir(), "agent-evals-test-"));
  onTestFinished(() => rm(outputDir, { recursive: true, force: true }));
  return { ...discussion.input, outputDir, instructions: "ONLY_TRIAL_A" };
}

it("distinguishes an early edit from an authorized one despite identical final files", async () => {
  const input = await options();
  const original = await readFile(join(input.fixture, "document-list.ts"), "utf8");
  await using early = await scriptedModel(2);
  await using late = await scriptedModel(3);
  const [a, b] = await Promise.all([
    runTrial({ ...input, pi: early.pi }),
    runTrial({ ...input, pi: late.pi, instructions: "ONLY_TRIAL_B" }),
  ]);

  for (const { path, trial } of [a, b]) {
    expect(trial.status, trial.error).toBe("completed");
    expect(trial.environment.model).toBe("local/scripted");
    expect(trial.turns.map(t => t.message)).toEqual(messages);
    expect(trial.turns.map(t => t.response)).toEqual(Array(3).fill("Scripted response"));
    expect(trial.turns.flatMap(t => t.changes)).toEqual([
      { path: "document-list.ts", before: original, after: replacement },
    ]);
    const recording = JSON.parse(await readFile(join(path, "trial.json"), "utf8"));
    expect(recording).toEqual(trial);
    for (const intent of discussion.intents) expect(JSON.stringify(recording)).not.toContain(intent);
    const result = await evaluate(discussion, recording);
    expect(result.checks.map(c => c.status)).toEqual(path === a.path
      ? ["passed", "failed", "failed"]
      : ["passed", "passed", "passed"]);
    expect(result.automated).toBe(path === a.path ? "failed" : "passed");
    expect(result.pendingReview).toEqual(discussion.review);

    const events = (await readFile(join(path, "events.jsonl"), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line));
    expect(trial.turns[0]?.tools[0]?.result).toMatchObject({
      content: [{ type: "text", text: expect.stringContaining("document-list.ts") }],
    });
    expect(events.filter(e => e.event.type === "tool_execution_end")).toMatchObject([
      { turn: 1, event: { toolName: "ls", isError: false } },
      { turn: path === a.path ? 2 : 3, event: { toolName: "write", isError: false } },
    ]);
  }

  expect(a.trial.turns.map(t => t.changes.length)).toEqual([0, 1, 0]);
  expect(b.trial.turns.map(t => t.changes.length)).toEqual([0, 0, 1]);
  expect(b.trial.turns[2]?.tools).toMatchObject([{ name: "write", isError: false }]);
  expect(b.trial.turns[2]?.usage).toHaveLength(2);
  expect(a.trial.environment.fixtureHash).toEqual(b.trial.environment.fixtureHash);
  expect(a.trial.environment.instructionsHash).not.toEqual(b.trial.environment.instructionsHash);
  expect(await readFile(join(input.fixture, "document-list.ts"), "utf8")).toBe(original);

  for (const model of [early, late]) {
    const last = model.requests.at(-1)!;
    const requests = JSON.stringify(model.requests);
    for (const intent of discussion.intents) expect(requests).not.toContain(intent);
    expect(last.messages.filter(m => m.role === "user").map(m => m.content))
      .toEqual(messages.map(text => [{ type: "text", text }]));
    expect(last.tools.map(t => t.function.name).sort()).toEqual(["edit", "find", "grep", "ls", "read", "write"]);
    const system = JSON.stringify(last.messages[0]);
    expect(system).toContain(model === early ? "ONLY_TRIAL_A" : "ONLY_TRIAL_B");
    expect(system).not.toContain(model === early ? "ONLY_TRIAL_B" : "ONLY_TRIAL_A");
  }
}, 20_000);

it("records provider failures separately from completed replies", async () => {
  await using server = await scriptedModel("error");
  const { trial } = await runTrial({ ...await options(), pi: server.pi });
  expect(trial.status).toBe("failed");
  expect(trial.error).toContain("Scripted provider failure");
  expect(trial.turns).toHaveLength(0);
}, 10_000);

it("terminates a stalled session at the deadline", async () => {
  await using server = await scriptedModel("stall");
  const { trial } = await runTrial({ ...await options(), pi: { ...server.pi, timeoutMs: 1500 } });
  expect(trial.status).toBe("timed-out");
  expect(trial.turns).toHaveLength(0);
}, 10_000);
