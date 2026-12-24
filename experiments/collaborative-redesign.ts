import { join } from "node:path";
import original from "../scenarios/collaborative-redesign.ts";
import approach from "../scenarios/redesign-approach.ts";
import processFirst from "../scenarios/redesign-process.ts";
import { experiment } from "../src/experiment.ts";
import { profileDir } from "../src/pi.ts";

export default experiment({
  name: "Collaborative redesign",
  scenarios: [original, approach, processFirst],
  repetitions: 3,
  maxTrials: 9,
  defaults: { model: "github-copilot/gpt-6.3-astra", thinking: "high" },
  variants: { current: { instructions: join(profileDir(), "AGENTS.md") } },
});
