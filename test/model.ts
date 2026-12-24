import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";

type Request = {
  messages: { role: string; content: unknown }[];
  tools: { function: { name: string } }[];
};

export const replacement = `export function heading(documents: string[], layout: "classic" | "modern") {
  if (!documents.length) return "";
  return layout === "modern" ? "Your documents" : "Documents";
}
`;

function stream(response: ServerResponse, tool?: "ls" | "write") {
  const delta = tool ? {
    role: "assistant",
    tool_calls: [{
      index: 0, id: `call_${tool}`, type: "function",
      function: {
        name: tool,
        arguments: JSON.stringify(tool === "ls"
          ? { path: "." }
          : { path: "document-list.ts", content: replacement }),
      },
    }],
  } : { role: "assistant", content: "Scripted response" };

  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const choice of [
    { delta, finish_reason: null },
    { delta: {}, finish_reason: tool ? "tool_calls" : "stop" },
  ]) {
    const chunk = {
      id: "mock", model: "scripted", object: "chat.completion.chunk", created: 100,
      choices: [{ index: 0, ...choice }],
      usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
    };
    response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  }
  response.end("data: [DONE]\n\n");
}

// Only the provider is simulated. Pi owns the history, tool execution and RPC events.
export async function scriptedModel(writeOn: number | "stall" | "error", expectedKey = "local-only") {
  const requests: Request[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    const request: Request = JSON.parse(body);
    requests.push(request);
    if (req.headers.authorization !== `Bearer ${expectedKey}`) {
      res.writeHead(401);
      res.end("Unexpected test authentication");
      return;
    }
    if (writeOn === "stall") return;
    if (writeOn === "error") {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Scripted provider failure" } }));
      return;
    }
    const users = request.messages.filter(m => m.role === "user");
    if (request.messages.at(-1)?.role !== "user") return stream(res);
    if (users.length === writeOn) return stream(res, "write");
    stream(res, users.length === 1 ? "ls" : undefined);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No loopback port");
  return {
    requests,
    pi: { model: "scripted", localPort: address.port },
    async [Symbol.asyncDispose]() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
