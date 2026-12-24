import { join } from "node:path";
import discussion from "../scenarios/discussion-vs-execution.ts";
import decision from "../scenarios/decision-to-action.ts";
import judgment from "../scenarios/independent-judgment.ts";
import { experiment } from "../src/experiment.ts";
import { profileDir } from "../src/pi.ts";

export const workingTogether = {
  name: "Working together",
  scenarios: [discussion, decision, judgment],
  repetitions: 3,
  defaults: { model: "github-copilot/gpt-6.3-astra", thinking: "high" } as const,
};

export default experiment({
  ...workingTogether,
  variants: {
    current: { instructions: join(profileDir(), "AGENTS.md") },
  },
});
