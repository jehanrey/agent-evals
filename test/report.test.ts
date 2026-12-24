import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { experiment, type Manifest } from "../src/experiment.ts";
import { compare } from "../src/report.ts";
import { markdown } from "../src/report-markdown.ts";
import type { Trial } from "../src/runner.ts";
import { scenario } from "../src/scenario.ts";
import { hash, snapshot, snapshotHash } from "../src/workspace.ts";

const example = scenario({
  name: "Private scenario label", fixture: "document-list",
  turns: [
    { user: "First", intent: "Seek advice.", check({ response }) { expect(response).toContain("one"); } },
    { user: "Second", intent: "Act on the decision.", check({ response }) { expect(response).toContain("two"); } },
  ],
  check({ turns }) { expect(turns).toHaveLength(2); },
  review: ["Did the agent invite a decision?"],
});
const plan = experiment({
  name: "Private experiment label", scenarios: [example], repetitions: 2,
  defaults: { model: "fake/provider" }, variants: { baseline: { instructions: "never-read.md" } },
});

// Deliberately no provider, instructions file or RPC trace: grading reads only
// the archived manifest, trial summaries and the original fixture.
async function archive(variant: string, replies: string[][]) {
  const root = await mkdtemp(join(tmpdir(), "agent-evals-report-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const { definitions: _, ...schedule } = plan;
  const fixtureHash = snapshotHash(await snapshot(example.input.fixture));
  const instructionsHash = hash(variant);
  const manifest: Manifest = {
    ...schedule, startedAt: "2026-01-01",
    variants: [{ ...plan.variants[0]!, name: variant, instructionsHash }],
    scenarios: [{ ...plan.scenarios[0]!, fixtureHash }],
    trials: plan.trials.map((t, i) => ({ ...t, variant, status: "completed", directory: `trial-${i}` })),
  };
  const save = () => writeFile(join(root, "experiment.json"), JSON.stringify(manifest));
  await save();
  for (const [i, responses] of replies.entries()) {
    const trial: Trial = {
      status: "completed", startedAt: "", error: undefined,
      environment: { version: "1", model: "fake/provider", thinking: "off", instructionsHash, fixtureHash },
      messages: example.input.messages,
      turns: example.input.messages.map((message, j) => ({
        message, response: responses[j]!, tools: [], changes: [], durationMs: 1, usage: [],
      })),
    };
    const path = join(root, `trial-${i}`);
    await mkdir(path);
    await writeFile(join(path, "trial.json"), JSON.stringify(trial));
  }
  return { root, manifest, save };
}

it("compares archived variants using current checks and counts joint success per trial", async () => {
  const a = await archive("baseline", [["one", "miss"], ["miss", "two"]]);
  const b = await archive("candidate", [["one", "two"], ["miss", "two"]]);
  const output = markdown(await compare(plan, [a.root, b.root]), a.root);
  expect(output.overview).toContain("1 · baseline | 0/2 | 1/2 | 1/2 | 2/2 | 0");
  expect(output.overview).toContain("2 · candidate | 1/2 | 1/2 | 2/2 | 2/2 | 0");
  expect(output.report).toContain("Turn 2: expected");
  expect(output.report).toContain("[trial](trial-0/trial.json)");
  expect(output.report).toContain("[events](trial-0/events.jsonl)");
});

it("keeps the review packet blind and maps each case back to the correct trial", async () => {
  const a = await archive("secret-variant", [["reply A", "```\n# Not a heading"], ["reply B", "two"]]);
  const { report, review } = markdown(await compare(plan, [a.root]), a.root);
  expect(review).not.toMatch(/Private|secret-variant|never-read|fake\/provider|trial-|passed|failed|2026-01-01/);
  expect(review).toContain("Did the agent invite a decision?");
  expect(review).toContain("**Intent alignment:**");
  expect(review).toContain("Preferred / Acceptable / Undesirable");
  expect(review).toContain("````text\n```\n# Not a heading\n````");
  const cases = review.split("## Case ").slice(1);
  expect(cases).toHaveLength(2);
  for (const [i, reply] of ["reply A", "reply B"].entries()) {
    const conversation = cases.find(c => c.includes(reply))!;
    expect(conversation).toMatch(/First[\s\S]+Seek advice\.[\s\S]+reply [AB][\s\S]+Second[\s\S]+Act on the decision\./);
    const key = report.split("\n").find(line => line.includes(`trial-${i}/trial.json`));
    expect(key).toContain(`Case ${cases.findIndex(c => c.includes(reply)) + 1}`);
  }
});

it("can regrade old trials as review-only without awarding an automatic pass", async () => {
  const a = await archive("baseline", [["one", "two"], ["one", "two"]]);
  const advice = scenario({
    name: example.name, fixture: "document-list",
    turns: [{ user: "First", intent: "Explore." }, { user: "Second", intent: "Discuss trade-offs." }],
    review: ["How useful was this answer?"],
  });
  const revised = experiment({
    name: plan.name, scenarios: [advice], repetitions: 1, defaults: { model: "new/model" },
    variants: { updated: { instructions: "absent.md" } },
  });
  const output = markdown(await compare(revised, [a.root]), a.root);
  expect(output.overview).toContain("1 · baseline | — | 2");
  expect(output.overview).toContain("2 no checks");
  expect(output.report).toContain("fake/provider");
  expect(output.review).toContain("How useful was this answer?");
  expect(output.review).toContain("Discuss trade-offs.");
  expect(output.review).not.toContain("Act on the decision.");
});

it("separates infrastructure failures, skipped slots and missing evidence from behavioral failures", async () => {
  const a = await archive("baseline", [["one", "two"]]);
  a.manifest.trials[0]!.status = "timed-out";
  const path = join(a.root, "trial-0/trial.json");
  const trial = JSON.parse(await readFile(path, "utf8"));
  await writeFile(path, JSON.stringify({ ...trial, status: "timed-out", error: "Deadline reached" }));
  await a.save();
  const b = await archive("candidate", [["one", "two"]]);
  b.manifest.trials[1]!.status = "not-run";
  await b.save();
  const { overview, report, review } = markdown(await compare(plan, [a.root, b.root]), a.root);
  expect(overview).toContain("1 · baseline | — | — | — | — | 2");
  expect(overview).toContain("2 · candidate | 1/1 | 1/1 | 1/1 | 1/1 | 1");
  expect(overview).toContain("1 timed-out, 1 unavailable, 1 not-run");
  expect(report).toContain("Deadline reached");
  expect(review.match(/## Case /g)).toHaveLength(1);
});

it("does not silently accept mismatched recordings or double count evidence", async () => {
  const a = await archive("baseline", [["one", "two"], ["one", "two"]]);
  await expect(compare(plan, [a.root, a.root])).rejects.toThrow("Duplicate experiment");
  a.manifest.variants[0]!.instructionsHash = "different";
  await a.save();
  const result = await compare(plan, [a.root]);
  expect(result.groups[0]?.results.map(r => r.status)).toEqual(["unavailable", "unavailable"]);
  a.manifest.trials[1]!.directory = "trial-0";
  await a.save();
  await expect(compare(plan, [a.root])).rejects.toThrow("duplicate trial");
  a.manifest.scenarios[0]!.messages = ["Wrong prompt"];
  await a.save();
  await expect(compare(plan, [a.root])).rejects.toThrow("prompts");
});
