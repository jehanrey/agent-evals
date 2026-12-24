import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Plan } from "./experiment.ts";
import { compare } from "./report.ts";
import { markdown } from "./report-markdown.ts";

async function main([name, ...directories]: string[]) {
  if (!name || !/^[a-z0-9-]+$/.test(name) || !directories.length) {
    throw new Error("Usage: pnpm report <experiment-name> <experiment-directory> [...]");
  }
  const { default: plan }: { default: Plan } = await import(`../experiments/${name}.ts`);
  const comparison = await compare(plan, directories);
  await mkdir("runs", { recursive: true });
  const output = await mkdtemp(join("runs", "report-"));
  const { overview, report, review } = markdown(comparison, output);
  await writeFile(join(output, "report.md"), report);
  await writeFile(join(output, "review.md"), review);
  console.log(overview);
  console.log(`\nBlind review: ${output}/review.md\nReport and key: ${output}/report.md`);
  if (comparison.groups.some(g => g.results.some(r => r.status !== "completed"))) {
    console.error("Incomplete evidence. See the report for excluded trials.");
    process.exitCode = 2;
  }
}

await main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 2;
});
