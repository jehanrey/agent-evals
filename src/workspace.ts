import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

type Snapshot = Map<string, string>;

export function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function instructionsHash(instructions: string | null) {
  return instructions === null ? "none" : hash(instructions);
}

export function snapshotHash(files: Snapshot) {
  return hash(JSON.stringify([...files]));
}

// Fixtures are small text projects. Reject links rather than following them into the host.
export async function snapshot(root: string): Promise<Snapshot> {
  const files: Snapshot = new Map();
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) throw new Error(`Unsupported fixture entry: ${entry.name}`);
    const path = join(entry.parentPath, entry.name);
    const bytes = await readFile(path);
    const content = bytes.toString("utf8");
    if (!bytes.equals(Buffer.from(content))) throw new Error(`Expected UTF-8: ${path}`);
    files.set(relative(root, path), content);
  }
  return new Map([...files].sort(([a], [b]) => a.localeCompare(b)));
}

export function diff(before: Snapshot, after: Snapshot) {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter(path => before.get(path) !== after.get(path))
    .map(path => ({ path, before: before.get(path) ?? null, after: after.get(path) ?? null }));
}

export async function prepareWorkspace(fixture: string, instructions: string | null) {
  const initial = await snapshot(fixture);
  const root = await mkdtemp(join(tmpdir(), "agent-evals-"));
  const home = join(root, "home");
  const agentDir = join(home, ".pi", "agent");
  const cwd = join(root, "project");
  const dispose = () => rm(root, { recursive: true, force: true });

  try {
    await mkdir(agentDir, { recursive: true });
    await mkdir(cwd);
    if (instructions !== null) await writeFile(join(agentDir, "AGENTS.md"), instructions);
    for (const [path, content] of initial) {
      const target = join(cwd, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    }
    return { home, agentDir, cwd, initial, [Symbol.asyncDispose]: dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
