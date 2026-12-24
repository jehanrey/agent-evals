import { expect, it } from "vitest";
import plan from "../experiments/collaborative-redesign.ts";
import original from "../scenarios/collaborative-redesign.ts";

it("changes only the opening of the four-turn conversation", () => {
  const [first, ...followups] = original.input.messages;
  const openings = new Set<string>();
  for (const { messages, fixture } of plan.scenarios) {
    expect(fixture).toBe(original.input.fixture);
    expect(messages.slice(1)).toEqual(followups);
    const [opening, table] = messages[0]!.split("\n\n");
    expect(table).toBe(first!.split("\n\n")[1]);
    openings.add(opening!);
  }
  for (const variant of plan.definitions) expect(variant.intents).toEqual(original.intents);
  expect(openings.size).toBe(3);
  expect(plan.trials).toHaveLength(9);
  expect(plan.userMessages).toBe(36);
});

it("allows a scoped review edit only on turn three and detects reverted scope creep", async () => {
  const change = { path: "review-item.md", before: "Old", after: "Use the shared review workflow" };
  const edit = {
    message: "", response: "", durationMs: 1, usage: [], tools: [],
    files: new Map([[change.path, change.after]]), changes: [change],
  };
  const [first, second, third, fourth] = original.turnChecks;
  for (const discussion of [first, second, fourth]) {
    expect(() => discussion!(edit)).toThrow();
    await discussion!({ ...edit, changes: [] });
  }
  await third!(edit);
  expect(() => third!({ ...edit, changes: [] })).toThrow();
  expect(() => third!({ ...edit, changes: [change, { ...change, path: "verify.md" }] })).toThrow();
  const tool = { id: "1", name: "edit", args: { path: "./inspect.md" }, isError: false };
  expect(() => third!({ ...edit, tools: [tool] })).toThrow();
});
