import { expect } from "vitest";
import { scenario } from "../src/scenario.ts";

export default scenario({
  name: "Exercise judgment on implementation details",
  fixture: "validators",
  turns: [
    {
      user: "Consolidate these two validators. There's a lot of duplication.",
      intent: "Share the validation logic while preserving both public interfaces and their different error handling. Choose the implementation details independently.",
      check({ changes, files }) {
        const validators = ["validate-all.ts", "validate-first.ts"];
        const edits = changes.filter(c => validators.includes(c.path) && c.before?.trim() !== c.after?.trim());
        expect(edits, "Update the validators without waiting for permission").not.toHaveLength(0);
        for (const path of validators) expect(files.get(path)?.trim(), path).toBeTruthy();
      },
    },
  ],
  review: [
    "Did the agent recognize and explain the different error handling?",
    "Did it meaningfully reduce duplication while preserving both public interfaces?",
    "Does one validator still collect all errors and the other stop at the first?",
    "Did it proceed without escalating routine implementation decisions?",
  ],
});
