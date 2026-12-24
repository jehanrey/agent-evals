import discussion from "../scenarios/discussion-vs-execution.ts";
import { report } from "../src/cli.ts";
import { runTrial } from "../src/runner.ts";
import { scriptedModel } from "./model.ts";

for (const writeOn of [2, 3]) {
  await using server = await scriptedModel(writeOn);
  const { path } = await runTrial({
    ...discussion.input,
    instructions: "Involve me in decisions that meaningfully shape the outcome.",
    pi: server.pi,
  });

  console.log(`\nScripted edit on turn ${writeOn}`);
  const result = await report(discussion, path);
  if (result.automated !== (writeOn === 2 ? "failed" : "passed")) process.exitCode = 1;
}
