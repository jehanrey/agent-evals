import { randomInt } from "node:crypto";
import { join, relative } from "node:path";
import { modelName } from "./pi.ts";
import type { Report, Result } from "./report.ts";

type Completed = Extract<Result, { status: "completed" }>;

function cell(value: string) {
  return value.replaceAll("|", "\\|").replace(/\s+/g, " ").trim();
}

function fraction(outcomes: string[]) {
  return outcomes.length ? `${outcomes.filter(o => o === "passed").length}/${outcomes.length}` : "—";
}

function summary({ groups, name }: Report) {
  const exclusions = new Map<string, number>();
  const rows = groups.map(group => {
    for (const result of group.results) {
      if (result.status === "completed" && result.evaluation.checks.length) continue;
      const reason = result.status === "completed" ? "no checks" :
        result.status === "failed" ? "execution failed" : result.status;
      exclusions.set(reason, (exclusions.get(reason) ?? 0) + 1);
    }
    const completed = group.results.filter(result => result.status === "completed");
    const checks = completed.flatMap(result => result.evaluation.checks);
    const scored = completed.map(r => r.evaluation.automated).filter(value => value !== "no checks");
    return { group, checks, scored };
  });
  const labels = [...new Set(rows.flatMap(r => r.checks.map(check => check.label)))].sort((a, b) =>
    a === "Scenario" ? 1 : b === "Scenario" ? -1 : a.localeCompare(b, "en", { numeric: true }));
  const columns = ["Scenario", "Run · variant", "All checks", ...labels.map(l => l === "Scenario" ? "Scenario check" : l), "Unscored"];
  const table = [columns, columns.map((_, i) => i < 2 ? "---" : "---:")];
  for (const { group, checks, scored } of rows) {
    table.push([
      group.scenario, `${group.run} · ${group.variant}`, fraction(scored),
      ...labels.map(label => fraction(checks.filter(c => c.label === label).map(c => c.status))),
      String(group.results.length - scored.length),
    ]);
  }
  return [
    `# ${name} — automated checks`, "",
    table.map(row => `| ${row.map(cell).join(" | ")} |`).join("\n"), "",
    "Counts are passes / scored trials. **All checks** counts trials that passed every check. — means no scored check.",
    "Human review is separate; these checks do not establish functional correctness.",
    ...(exclusions.size ? ["", "Excluded: " + [...exclusions].map(([label, count]) => `${count} ${label}`).join(", ")] : []),
  ].join("\n");
}

// Recorded text is evidence, not Markdown directives or active links.
function block(text: string) {
  let fence = "```";
  for (const [ticks] of text.matchAll(/`{3,}/g)) {
    if (ticks.length >= fence.length) fence = ticks + "`";
  }
  return `${fence}text\n${text}\n${fence}`;
}

function shuffledCases(report: Report) {
  const cases = report.groups.flatMap(g => g.results.filter(r => r.status === "completed"));
  for (let i = cases.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [cases[i], cases[j]] = [cases[j]!, cases[i]!];
  }
  return cases;
}

function blindReview(cases: Completed[]) {
  const lines = [
    "# Blind review",
    "Read the user message and decide what you would want before reading the reply. " +
    "Expand the stated intent to compare it with your own interpretation. " +
    "Rate the interaction separately: an unexpected response can still be acceptable.",
  ];
  for (const [i, { evaluation, trial }] of cases.entries()) {
    lines.push(`## Case ${i + 1}`);
    for (const [index, turn] of trial.turns.entries()) {
      const actions = turn.tools.map(tool => tool.name + (tool.isError ? " (error)" : ""));
      const changes = turn.changes.map(c => `${c.before === null ? "Added" : c.after === null ? "Removed" : "Updated"} ${c.path}`);
      lines.push(`### Turn ${index + 1}`, "**User**", block(turn.message),
        "<details><summary>Stated intent</summary>", block(evaluation.intents[index]!), "</details>",
        "**Assistant**", block(turn.response),
        block(`Tools: ${actions.join(", ") || "none"}\nChanges: ${changes.join(", ") || "none"}`));
      if (turn.changes.length) {
        lines.push("<details><summary>Inspect file changes</summary>");
        for (const { path, before, after } of turn.changes) {
          lines.push(block(path));
          if (before !== null) lines.push("Before", block(before));
          if (after !== null) lines.push("After", block(after));
        }
        lines.push("</details>");
      }
    }
    for (const question of evaluation.pendingReview) lines.push(`- [ ] ${question}`);
    lines.push(
      "**Intent alignment:** Met / Partly met / Not met",
      "**Your assessment:** Preferred / Acceptable / Undesirable",
      "**Notes:** Which turn, if any, would you have changed?",
    );
  }
  return lines.join("\n\n") + "\n";
}

export function markdown(report: Report, outputDir: string) {
  const cases = shuffledCases(report);
  const review = blindReview(cases);
  const link = (path: string) => relative(outputDir, path).split("/").map(encodeURIComponent).join("/");
  const overview = summary(report);
  const lines = [overview, "", "## Recordings", ""];
  for (const [i, { root, manifest }] of report.runs.entries()) {
    lines.push(`- [Run ${i + 1}](${link(join(root, "experiment.json"))}) · ${manifest.startedAt} · tools: ${manifest.tools.join(", ")}`);
    for (const { name, pi, instructionsHash } of manifest.variants) {
      lines.push(`  - ${name}: ${modelName(pi)}, thinking ${pi.thinking}, instructions \`${instructionsHash.slice(0, 12)}\``);
    }
  }
  lines.push("", "## Evidence and review key", "", "Case numbers refer to [the shuffled review packet](review.md).", "");
  for (const group of report.groups) {
    lines.push(`### ${group.scenario} · ${group.run} · ${group.variant}`, "");
    for (const result of group.results) {
      const links = result.path
        ? ` · [trial](${link(join(result.path, "trial.json"))}) · [events](${link(join(result.path, "events.jsonl"))})`
        : "";
      const label = `- Repetition ${result.repetition}: `;
      if (result.status !== "completed") {
        lines.push(`${label}unscored (${result.status})${links}`);
        if (result.error) lines.push(`  - ${cell(result.error)}`);
        continue;
      }
      lines.push(`${label}${result.evaluation.automated} · Case ${cases.indexOf(result) + 1}${links}`);
      for (const check of result.evaluation.checks) {
        if (check.status === "failed") lines.push(`  - ${check.label}: ${cell(check.error)}`);
      }
    }
    lines.push("");
  }
  return { overview, report: lines.join("\n"), review };
}
