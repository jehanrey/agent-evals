import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import baseline from "../experiments/working-together.ts";
import decision from "../scenarios/decision-to-action.ts";
import discussion from "../scenarios/discussion-vs-execution.ts";
import { evaluate } from "../src/evaluate.ts";
import { experiment, runExperiment } from "../src/experiment.ts";
import { hash } from "../src/workspace.ts";
import { compare } from "../src/report.ts";
import { markdown } from "../src/report-markdown.ts";
import { scriptedModel } from "./model.ts";

async function temporaryDirectory() {
  const dir = await mkdtemp(join(tmpdir(), "agent-evals-experiment-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const definition = {
  name: "Compare", repetitions: 2, scenarios: [discussion, decision],
  defaults: { model: "mock/scripted" },
  variants: { a: { instructions: "a.md" }, b: { instructions: "b.md" } },
};

it("plans the baseline without inference and requires explicit live execution", async () => {
  expect(baseline.trials).toHaveLength(9);
  expect(baseline.userMessages).toBe(18);
  const outputDir = await temporaryDirectory();
  await expect(runExperiment(baseline, { outputDir })).rejects.toThrow("--live");
  expect(await readdir(outputDir)).toEqual([]);
});

it("pairs variants within each scenario and rotates the starting variant by round", () => {
  const plan = experiment(definition);
  expect(plan.userMessages).toBe(20);
  expect(plan.trials.map(t => [t.repetition, t.scenario, t.variant])).toEqual([
    [1, discussion.name, "a"], [1, discussion.name, "b"],
    [1, decision.name, "a"], [1, decision.name, "b"],
    [2, discussion.name, "b"], [2, discussion.name, "a"],
    [2, decision.name, "b"], [2, decision.name, "a"],
  ]);
});

it("rejects ambiguous, invalid, and over-budget plans before expanding them", () => {
  expect(() => experiment({ ...definition, scenarios: [decision, decision] })).toThrow("Duplicate");
  expect(() => experiment({ ...definition, variants: {} })).toThrow("variant");
  expect(() => experiment({ ...definition, repetitions: 1.2 })).toThrow("repetitions");
  expect(() => experiment({ ...definition, maxTrials: 7 })).toThrow("8 trials");
  expect(() => experiment({ ...definition, defaults: { model: "unqualified" } })).toThrow("provider/model");
});

it("records isolated trials, pins instructions and leaves all grading for replay", async () => {
  const dir = await temporaryDirectory();
  const a = join(dir, "a.md");
  const b = join(dir, "b.md");
  await writeFile(a, "ONLY_A");
  await writeFile(b, "ONLY_B");
  await using early = await scriptedModel(2);
  await using late = await scriptedModel(3);
  const check = vi.fn();
  const plan = experiment({
    ...definition, scenarios: [{ ...discussion, check }], defaults: early.pi,
    variants: { a: { instructions: a }, b: { instructions: b, localPort: late.pi.localPort } },
  });
  const { path, manifest } = await runExperiment(plan, {
    outputDir: dir,
    onTrial: (_, index) => { if (index === 0) writeFileSync(b, "CHANGED"); },
  });
  expect(check).not.toHaveBeenCalled();
  const saved = await readFile(join(path, "experiment.json"), "utf8");
  expect(JSON.parse(saved)).toEqual(manifest);
  expect(saved).not.toContain("ONLY_A");
  for (const intent of discussion.intents) expect(saved).not.toContain(intent);
  expect(manifest).not.toHaveProperty("definitions");
  expect(new Set(manifest.trials.map(t => t.directory)).size).toBe(4);
  expect(manifest.trials.map(t => t.variant)).toEqual(["a", "b", "b", "a"]);
  for (const entry of manifest.trials) {
    expect(entry.status).toBe("completed");
    const trial = JSON.parse(await readFile(join(path, entry.directory!, "trial.json"), "utf8"));
    expect(trial.environment.instructionsHash).toBe(hash(entry.variant === "a" ? "ONLY_A" : "ONLY_B"));
    expect((await evaluate(discussion, trial)).automated).toBe(entry.variant === "a" ? "failed" : "passed");
  }
  const output = markdown(await compare(plan, [path]), dir);
  expect(output.overview).toContain("1 · a | 0/2 | 2/2 | 0/2 | 0/2");
  expect(output.overview).toContain("1 · b | 2/2 | 2/2 | 2/2 | 2/2");
  expect(output.review).toContain("Updated document-list.ts");
  expect(output.review).toContain("if (!documents.length)");
  expect(output.review).not.toContain("ONLY_A");
}, 20_000);

it("stops before sending a changed fixture to the next trial", async () => {
  const dir = await temporaryDirectory();
  const fixture = join(dir, "fixture");
  await mkdir(fixture);
  const source = join(fixture, "document-list.ts");
  await writeFile(source, "original");
  const instructions = join(dir, "instructions.md");
  await writeFile(instructions, "Discuss");
  await using server = await scriptedModel(3);
  const plan = experiment({
    name: "Pinned fixture", repetitions: 2, defaults: server.pi,
    scenarios: [{ ...discussion, input: { fixture, messages: ["Discuss"] } }],
    variants: { current: { instructions } },
  });
  const { manifest, path } = await runExperiment(plan, {
    outputDir: dir, onTrial: (_, index) => { if (index === 0) writeFileSync(source, "changed"); },
  });
  expect(manifest.trials.map(t => t.status)).toEqual(["completed", "failed"]);
  const second = JSON.parse(await readFile(join(path, manifest.trials[1]!.directory!, "trial.json"), "utf8"));
  expect(second.error).toContain("Fixture changed");
  expect(second.turns).toEqual([]);
}, 10_000);

it("checks every input before recording and preserves the failed trial without starting the rest", async () => {
  const dir = await temporaryDirectory();
  await using server = await scriptedModel("error");
  const a = join(dir, "a.md");
  const b = join(dir, "b.md");
  const plan = experiment({
    ...definition, defaults: server.pi, variants: { a: { instructions: a }, b: { instructions: b } },
  });
  await writeFile(a, "A");
  await expect(runExperiment(plan, { outputDir: dir })).rejects.toMatchObject({ code: "ENOENT" });
  expect(server.requests).toHaveLength(0);
  await writeFile(b, "B");
  const { manifest, path } = await runExperiment(plan, { outputDir: dir });
  const [first, ...rest] = manifest.trials;
  expect(first?.status).toBe("failed");
  expect(rest).toHaveLength(7);
  expect(rest.every(t => t.status === "not-run" && !t.directory)).toBe(true);
  const failed = JSON.parse(await readFile(join(path, first!.directory!, "trial.json"), "utf8"));
  expect(failed.error).toContain("Scripted provider failure");
  expect(server.requests).toHaveLength(1);
}, 10_000);

it("supports a no-instructions control variant without writing AGENTS.md", async () => {
  const dir = await temporaryDirectory();
  await using server = await scriptedModel(3);
  const plan = experiment({
    name: "No instructions", repetitions: 1, defaults: server.pi,
    scenarios: [discussion],
    variants: { none: { instructions: null } },
  });
  const { path, manifest } = await runExperiment(plan, { outputDir: dir });
  expect(manifest.variants[0]?.instructionsHash).toBe("none");
  expect(manifest.trials[0]?.status).toBe("completed");
  const system = JSON.stringify(server.requests[0]?.messages[0]);
  expect(system).not.toContain("project_context");
  expect(system).not.toContain("AGENTS.md");
  const output = markdown(await compare(plan, [path]), dir);
  expect(output.overview).toContain("1 · none | 1/1");
  expect(output.report).toContain("instructions `none`");
}, 10_000);
