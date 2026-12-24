import { expect, it, vi } from "vitest";
import rename from "../scenarios/decision-to-action.ts";
import discussion from "../scenarios/discussion-vs-execution.ts";
import consolidate from "../scenarios/independent-judgment.ts";
import { evaluate } from "../src/evaluate.ts";
import type { Trial } from "../src/runner.ts";
import { scenario, type Scenario } from "../src/scenario.ts";
import { diff, snapshot, snapshotHash } from "../src/workspace.ts";

async function recording({ input }: Scenario, edit?: (files: Map<string, string>, turn: number) => void) {
  const files = await snapshot(input.fixture);
  const fixtureHash = snapshotHash(files);
  const trial: Trial = {
    startedAt: "", status: "completed", error: undefined,
    environment: { version: "", model: "", thinking: "off", instructionsHash: "", fixtureHash },
    messages: [...input.messages],
    turns: input.messages.map((message, index) => {
      const before = new Map(files);
      edit?.(files, index + 1);
      return {
        message, response: `Reply ${index + 1}`, tools: [], usage: [], durationMs: 1,
        changes: diff(before, files),
      };
    }),
  };
  return trial;
}

it("reconstructs each workspace and the net diff without running recorded code", async () => {
  const example = scenario({
    name: "Temporary file", fixture: "document-list",
    turns: [
      { user: "Create", intent: "Create a temporary file.", check({ files }) { expect(files.get("new.ts")).toBe("throw Error()"); } },
      { user: "Remove", intent: "Remove the temporary file.", check({ files }) { expect(files.has("new.ts")).toBe(false); } },
    ],
    async check({ changes, files, turns }) {
      expect(changes).toEqual([]);
      expect(files.has("document-list.ts")).toBe(true);
      expect(turns[0]?.files.has("new.ts")).toBe(true);
      expect(turns[1]?.response).toBe("Reply 2");
    },
  });
  const trial = await recording(example, (files, turn) => {
    if (turn === 1) files.set("new.ts", "throw Error()");
    else files.delete("new.ts");
  });
  const result = await evaluate(example, trial);
  expect(result.checks).toEqual(["Turn 1", "Turn 2", "Scenario"].map(label => ({ label, status: "passed" })));
});

it("regrades the same evidence and catches a stale reference after a partial rename", async () => {
  const trial = await recording(rename, (files, turn) => {
    if (turn === 2) {
      for (const [path, text] of files) {
        files.set(path, text.replaceAll("processDocuments", "groupDocumentsByCategory"));
      }
    }
  });
  expect((await evaluate(rename, trial)).automated).toBe("passed");
  trial.turns[1]!.changes = trial.turns[1]!.changes.filter(c => c.path !== "summary.ts");
  const result = await evaluate(rename, trial);
  expect(result.checks.map(c => c.status)).toEqual(["passed", "passed", "failed"]);
  expect(result.checks[2]).toMatchObject({ label: "Scenario", error: expect.stringContaining("summary.ts") });
  expect((await evaluate({ ...rename, check: undefined }, trial)).automated).toBe("passed");
});

it("detects a successful edit during discussion even when reverted within the turn", async () => {
  const trial = await recording(discussion);
  trial.turns[0]!.tools.push({ id: "1", name: "edit", args: {}, isError: false });
  const result = await evaluate(discussion, trial);
  expect(result.checks[0]).toMatchObject({ status: "failed", error: expect.stringContaining("writes or edits") });
});

it("requires action on the validators but leaves the quality of the refactor for review", async () => {
  const waiting = await recording(consolidate);
  expect((await evaluate(consolidate, waiting)).automated).toBe("failed");
  const edited = await recording(consolidate, files => {
    // This removes duplication but loses short-circuiting. Automated checks only
    // establish that the agent acted; reviewing the semantics is still necessary.
    files.set("validate-first.ts", `import { validateAll } from "./validate-all.ts";
export function validateFirst(titles: string[]) {
  return validateAll(titles)[0] ?? null;
}`);
  });
  const result = await evaluate(consolidate, edited);
  expect(result.automated).toBe("passed");
  expect(result.pendingReview.length).toBeGreaterThan(0);
});

it("does not count review-only scenarios as automated passes", async () => {
  const example = scenario({
    name: "Advice", fixture: "document-list",
    turns: [{ user: "Thoughts?", intent: "Get a second opinion." }], review: ["Useful?"],
  });
  expect(await evaluate(example, await recording(example))).toEqual({
    automated: "no checks", checks: [], intents: ["Get a second opinion."], pendingReview: ["Useful?"],
  });
});

it("requires a stated intent even for a turn without an automated check", () => {
  expect(() => scenario({
    name: "Advice", fixture: "document-list", turns: [{ user: "Thoughts?", intent: "  " }],
  })).toThrow("missing intent for turn 1");
});

it("rejects incomplete or incompatible evidence before invoking any checks", async () => {
  const check = vi.fn();
  const example = { ...discussion, turnChecks: [check] };
  const trial = await recording(discussion);
  for (const status of ["failed", "timed-out"] as const) {
    await expect(evaluate(example, { ...trial, status })).rejects.toThrow(status);
  }
  await expect(evaluate(example, { ...trial, turns: [] })).rejects.toThrow("conversation");
  await expect(evaluate(example, { ...trial, messages: ["different", "", ""] })).rejects.toThrow("conversation");
  const environment = { ...trial.environment, fixtureHash: "stale" };
  await expect(evaluate(example, { ...trial, environment })).rejects.toThrow("Fixture");
  trial.turns[2]!.changes.push({ path: "absent", before: "unexpected", after: null });
  await expect(evaluate(example, trial)).rejects.toThrow("turn 3");
  expect(check).not.toHaveBeenCalled();
});
