// A stand-in for pulumi-bot that records what it's sent. Run directly, it serves on the port given
// and appends each request to the file given, one JSON object a line.
import { appendFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface Received {
  path: string;
  authorization: string | undefined;
  body: unknown;
}

// A Slack message to this channel is refused, to exercise the failure path.
export const forbiddenChannel = "CFORBIDDEN";

export function startStubBot(port: number, onRequest: (r: Received) => void): Promise<Server & { url: string }> {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body: unknown = JSON.parse(raw || "null");
      onRequest({ path: req.url ?? "", authorization: req.headers.authorization, body });
      const [status, answer] = respond(req.url ?? "", body);
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(answer));
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve(Object.assign(server, { url: `http://127.0.0.1:${port}` }));
    });
  });
}

// Also stands in for GitHub's OIDC token endpoint, for tests that run an action off a runner.
export const stubOidcToken = "stub-oidc-token";

function respond(path: string, body: unknown): [number, unknown] {
  const url = new URL(path, "http://stub");
  if (url.pathname === "/oidc") {
    return url.searchParams.get("audience") === "devops-bot" ? [200, { value: stubOidcToken }] : [400, {}];
  }
  if (path === "/pull-requests/approvals") {
    return [200, {}];
  }
  if (path === "/slack/messages") {
    const channel = (body as { channel?: string } | null)?.channel;
    return channel === forbiddenChannel ? [403, { message: "not allowed to post there" }] : [202, {}];
  }
  return [404, { message: `no route ${path}` }];
}

if (import.meta.main) {
  const [port, log] = process.argv.slice(2);
  if (!port || !log) {
    throw new Error("usage: stub-bot.ts <port> <log file>");
  }
  const server = await startStubBot(Number(port), (r) => appendFileSync(log, `${JSON.stringify(r)}\n`));
  console.log(`stub pulumi-bot listening at ${server.url}`);
}
