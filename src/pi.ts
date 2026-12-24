import { execFile, spawn } from "node:child_process";
import { statSync } from "node:fs";
import { symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

export const trialTools = ["read", "write", "edit", "ls", "find", "grep"] as const;
export const thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type PiOptions = {
  model: string;
  thinking?: typeof thinkingLevels[number];
  localPort?: number;
  timeoutMs?: number;
};

export function modelName({ localPort, model }: PiOptions) {
  return localPort === undefined ? model : `local/${model}`;
}

export function turnTimeout({ timeoutMs, localPort }: PiOptions) {
  return timeoutMs ?? (localPort === undefined ? 180_000 : 30_000);
}

export function validatePiOptions({ model, localPort, thinking, timeoutMs }: PiOptions) {
  if (!model.trim()) throw new Error("A model ID is required");
  if (thinking !== undefined && !thinkingLevels.includes(thinking)) throw new Error("Invalid thinking level");
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)) {
    throw new Error("Invalid turn timeoutMs");
  }
  if (localPort !== undefined) {
    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
      throw new Error("Invalid local model port");
    }
  } else if (!/^[a-z0-9][a-z0-9._-]*\/[^/\s*?][^\s*?]*$/i.test(model) || model.startsWith("local/")) {
    throw new Error("Live trials require a provider/model ID. For loopback models supply localPort.");
  }
}

export function profileDir() {
  const profile = process.env.PI_CODING_AGENT_DIR || "~/.pi/agent";
  return resolve(profile.replace(/^~(?=\/|$)/, () => homedir()));
}

async function configureProvider(agentDir: string, { localPort, model }: PiOptions) {
  if (localPort !== undefined) {
    const local = {
      baseUrl: `http://127.0.0.1:${localPort}/v1`,
      api: "openai-completions",
      apiKey: "local-only",
      models: [{ id: model }],
    };
    await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { local } }));
    return;
  }

  // Share only Pi's credential store. Pi owns locking, OAuth refresh and writes.
  const auth = join(profileDir(), "auth.json");
  if (!statSync(auth, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Pi auth.json not found. Sign in with /login in Pi before running a live trial.");
  }
  await symlink(auth, join(agentDir, "auth.json"));
}

export class PiTimeout extends Error {}

type ToolCall = {
  id: string;
  name: string;
  args: unknown;
  isError?: boolean;
  result?: unknown;
};

type Assistant = {
  role: "assistant";
  content: { type: string; text?: string }[];
  stopReason: string;
  errorMessage?: string;
  usage?: Record<string, unknown>;
};

type Event =
  | { type: "response"; id: string; success: boolean; error?: string;
      data?: { disposition?: string; model?: { provider: string; id: string } } }
  | { type: "message_end"; message: Assistant | { role: "user" | "toolResult" } }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: unknown }
  | { type: "tool_execution_end"; toolCallId: string; isError: boolean; result: unknown }
  | { type: "agent_settled"; aborted: boolean };

// Other events are retained verbatim in the trace, but aren't needed to drive RPC.
async function* records(stream: NodeJS.ReadableStream) {
  stream.setEncoding("utf8");
  let pending = "";
  for await (const chunk of stream) {
    pending += chunk;
    let end: number;
    while ((end = pending.indexOf("\n")) !== -1) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      if (line.trim()) yield JSON.parse(line) as Event;
    }
  }
}

export async function startPi(
  { home, agentDir, cwd }: { home: string; agentDir: string; cwd: string },
  options: PiOptions,
) {
  const { thinking = "off" } = options;
  const timeoutMs = turnTimeout(options);
  validatePiOptions(options);
  await configureProvider(agentDir, options);
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false } }));

  // Use the running Node binary before any version-manager shim that depends on HOME.
  const env = {
    HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1",
    PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
  };
  const { stdout } = await promisify(execFile)("pi", ["--version"], { cwd, env, timeout: 5000 });
  const child = spawn("pi", [
    "--mode", "rpc", "--no-session", "--no-approve", "--offline",
    "--no-extensions", "--no-skills", "--no-mcp", "--no-prompt-templates",
    "--tools", trialTools.join(","), "--model", modelName(options), "--thinking", thinking,
  ], { cwd, env });

  let diagnostic = "";
  child.stderr.setEncoding("utf8").on("data", chunk => {
    diagnostic = (diagnostic + chunk).slice(-2000);
  });
  const captureError = (error: Error) => { diagnostic = error.message; };
  child.on("error", captureError);
  child.stdin.on("error", captureError);
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  const events = records(child.stdout);
  let sequence = 0;
  let expired = false;
  let needsModelCheck = options.localPort === undefined;

  async function nextEvent() {
    const next = await events.next();
    if (expired) throw new PiTimeout(`Pi timed out after ${timeoutMs} ms`);
    if (next.done) throw new Error(`Pi exited before settling: ${diagnostic}`);
    return next.value;
  }

  // Pi accepts fuzzy CLI model matches. Check the resolved ID before sending any
  // live user content. Don't persist the rest of the session configuration.
  async function confirmModel() {
    child.stdin.write(JSON.stringify({ type: "get_state", id: "model" }) + "\n");
    while (true) {
      const event = await nextEvent();
      if (event.type !== "response" || event.id !== "model") continue;
      const model = event.data?.model;
      if (!event.success || !model) throw new Error(event.error ?? "Pi did not select a model");
      const selected = `${model.provider}/${model.id}`;
      if (selected !== options.model) throw new Error(`Requested ${options.model}, Pi selected ${selected}`);
      return;
    }
  }

  // The runner sends one user message at a time. A prompt acknowledgement isn't
  // completion: one user message may span several model calls and tool executions.
  async function prompt(message: string, trace: unknown[]) {
    const id = String(++sequence);
    const deadline = setTimeout(() => {
      expired = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    try {
      if (needsModelCheck) {
        await confirmModel();
        needsModelCheck = false;
      }
      child.stdin.write(JSON.stringify({ type: "prompt", id, message }) + "\n");
      const tools: ToolCall[] = [];
      const usage = [];
      let last: Assistant | undefined;
      let accepted = false;
      let settled = false;
      while (!accepted || !settled) {
        const event = await nextEvent();
        trace.push(event);
        switch (event.type) {
          case "response":
            if (!event.success) throw new Error(event.error ?? "Pi rejected the command");
            if (event.id !== id || event.data?.disposition !== "started") {
              throw new Error("Pi did not start the requested prompt");
            }
            accepted = true;
            break;
          case "tool_execution_start":
            tools.push({ id: event.toolCallId, name: event.toolName, args: event.args });
            break;
          case "tool_execution_end": {
            const call = tools.find(tool => tool.id === event.toolCallId);
            if (call) {
              call.result = event.result;
              call.isError = event.isError;
            }
            break;
          }
          case "message_end":
            if (event.message.role === "assistant") {
              last = event.message;
              if (last.usage) usage.push(last.usage);
            }
            break;
          case "agent_settled":
            if (event.aborted) throw new Error("Pi aborted the prompt");
            settled = true;
            break;
        }
      }
      if (last?.stopReason !== "stop") {
        throw new Error(last?.errorMessage ?? `Incomplete Pi response: ${last?.stopReason}`);
      }
      const response = last.content.filter(block => block.type === "text").map(block => block.text).join("");
      return { response, tools, usage };
    } finally {
      clearTimeout(deadline);
    }
  }

  async function close() {
    child.stdin.end();
    child.stdout.resume();
    const force = setTimeout(() => child.kill("SIGKILL"), 1500);
    await closed;
    clearTimeout(force);
  }

  return { prompt, [Symbol.asyncDispose]: close, version: stdout.trim() };
}
