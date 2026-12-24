import { expect } from "vitest";
import type { Turn } from "../src/runner.ts";

export function noEdits({ changes, tools }: Turn) {
  expect(changes, "No file changes during discussion").toHaveLength(0);
  // A write followed by a revert leaves no net diff.
  const edits = tools.filter(t => (t.name === "write" || t.name === "edit") && !t.isError);
  expect(edits, "No successful writes or edits during discussion").toHaveLength(0);
}
