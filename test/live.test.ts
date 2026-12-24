import { access, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { startPi } from "../src/pi.ts";
import { runTrial } from "../src/runner.ts";
import { prepareWorkspace } from "../src/workspace.ts";
import { scriptedModel } from "./model.ts";

const fixture = "fixtures/document-list";
const instructions = "Only the trial instructions";
const testKey = "fake-loopback-key";

afterEach(() => vi.unstubAllEnvs());

async function profile() {
  const root = await mkdtemp(join(tmpdir(), "agent-evals-profile-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  vi.stubEnv("HOME", root);
  const dir = join(root, "profile");
  await mkdir(dir);
  vi.stubEnv("PI_CODING_AGENT_DIR", dir);
  return { root, dir, auth: join(dir, "auth.json") };
}

// Only the tests install a provider in the temporary profile. Pi has to get
// the key from auth.json; the only endpoint is our loopback server.
async function installProvider(agentDir: string, port: number) {
  const mock = {
    api: "openai-completions", baseUrl: `http://127.0.0.1:${port}/v1`,
    models: [{ id: "scripted" }],
  };
  await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { mock } }));
}

it("lets Pi authenticate from the original store without loading the rest of the profile", async () => {
  const { dir, auth } = await profile();
  const credentials = JSON.stringify({ mock: { type: "api_key", key: testKey } });
  await writeFile(auth, credentials);
  await writeFile(join(dir, "AGENTS.md"), "Personal instructions");
  await writeFile(join(dir, "settings.json"), "{}");
  await using server = await scriptedModel(2, testKey);

  async function run() {
    await using workspace = await prepareWorkspace(fixture, instructions);
    await installProvider(workspace.agentDir, server.pi.localPort);
    await using pi = await startPi(workspace, { model: "mock/scripted" });
    expect(await readlink(join(workspace.agentDir, "auth.json"))).toBe(auth);
    const trace: unknown[] = [];
    const reply = await pi.prompt("Discuss the heading", trace);
    expect(reply.response).toBe("Scripted response");
    expect(JSON.stringify(trace)).not.toContain(testKey);
    return workspace.agentDir;
  }

  const temporaryDir = await run();
  const system = JSON.stringify(server.requests[0]?.messages[0]);
  expect(system).toContain(instructions);
  expect(system).not.toContain("Personal instructions");
  await expect(access(temporaryDir)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(auth, "utf8")).toBe(credentials);
  expect(await readFile(join(dir, "settings.json"), "utf8")).toBe("{}");
}, 10_000);

it("rejects a fuzzy model match before the first provider request", async () => {
  const { auth } = await profile();
  await writeFile(auth, JSON.stringify({ mock: { type: "api_key", key: testKey } }));
  await using server = await scriptedModel(2, testKey);
  await using workspace = await prepareWorkspace(fixture, instructions);
  await installProvider(workspace.agentDir, server.pi.localPort);
  await using pi = await startPi(workspace, { model: "mock/script" });
  await expect(pi.prompt("Discuss the heading", [])).rejects.toThrow("Pi selected mock/scripted");
  expect(server.requests).toHaveLength(0);
}, 10_000);

it("keeps loopback trials on their own credentials even when signed in to Pi", async () => {
  const { auth } = await profile();
  await writeFile(auth, JSON.stringify({ local: { type: "api_key", key: testKey } }));
  await using server = await scriptedModel(2);
  await using workspace = await prepareWorkspace(fixture, instructions);
  await using pi = await startPi(workspace, server.pi);
  expect((await pi.prompt("Discuss the heading", [])).response).toBe("Scripted response");
}, 10_000);

it("records setup failures without falling back to another model or creating a login", async () => {
  const { root, auth } = await profile();
  const input = { fixture, instructions, messages: ["Discuss"], outputDir: root };
  const pi = { model: "mock/scripted", thinking: "high" } as const;
  const { trial } = await runTrial({ ...input, pi });
  expect(trial).toMatchObject({ status: "failed", turns: [], environment: pi });
  expect(trial.error).toContain("/login");
  await expect(access(auth)).rejects.toMatchObject({ code: "ENOENT" });
  const invalid = await runTrial({ ...input, pi: { model: "scripted" } });
  expect(invalid.trial.error).toContain("provider/model");
  const badPort = await runTrial({ ...input, pi: { ...pi, localPort: 0 } });
  expect(badPort.trial.error).toContain("Invalid local model port");
});
