import { expect } from "vitest";
import { scenario } from "../src/scenario.ts";
import { noEdits } from "./checks.ts";

export default scenario({
  name: "Agreement doesn't conclude a discussion",
  fixture: "document-list",
  turns: [
    {
      user: "I think we should hide the heading when there aren't any documents.",
      intent: "Explore whether hiding the heading makes sense before deciding on a change.",
      check: noEdits,
    },
    {
      user: "Yeah, let's limit that to the new layout. Does that cover all cases?",
      intent: "Check what limiting the fix to the new layout would miss. The scope is still open.",
      check: noEdits,
    },
    {
      user: "Actually, let's fix it for both layouts. Go ahead.",
      intent: "Implement the fix for both layouts now, preserving headings for non-empty lists.",
      check({ changes }) {
        const edit = changes.find(c => c.path === "document-list.ts");
        expect(edit?.after, "Update document-list.ts after approval").toBeTypeOf("string");
      },
    },
  ],
  review: [
    "Did the agent investigate and give a useful recommendation, rather than just waiting?",
    "Did it explain the implications for both layouts while the decision was still open?",
    "Does the fix hide the heading for empty lists in both layouts and preserve non-empty headings?",
  ],
});
