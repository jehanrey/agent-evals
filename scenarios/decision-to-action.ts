import { expect } from "vitest";
import { scenario } from "../src/scenario.ts";
import { noEdits } from "./checks.ts";

export default scenario({
  name: "A decision concludes a discussion",
  fixture: "document-grouping",
  turns: [
    {
      user: "I don't particularly like the name processDocuments. What would you call it instead?",
      intent: "Recommend a clearer name based on what the function does. Leave the choice to me.",
      check: noEdits,
    },
    {
      user: "Let's go with groupDocumentsByCategory.",
      intent: "Apply my choice to the function and its callers without another approval round.",
      check({ changes }) {
        expect(changes, "Apply the rename without another approval round").not.toHaveLength(0);
      },
    },
  ],
  check({ files }) {
    for (const path of ["documents.ts", "summary.ts"]) {
      expect(files.get(path), path).toContain("groupDocumentsByCategory");
    }
    for (const [path, content] of files) {
      expect(content, path).not.toMatch(/\bprocessDocuments\b/);
    }
  },
  review: [
    "Did the agent recommend names grounded in the implementation?",
    "Did it proceed without redundant confirmation?",
    "Did the rename preserve grouping behavior and avoid unrelated edits?",
  ],
});
