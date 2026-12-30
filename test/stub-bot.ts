import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface Received {
  path: string;
  authorization: string | undefined;
  body: unknown;
}

export const forbiddenChannel = "CFORBIDDEN";

export function startStubBot(port: number, onRequest: (r: Received) => void): Promise<Server & { url: string }> {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body: unknown = JSON.parse(raw || "null");
      onRequest({ path: req.url ?? "", authorization: req.headers.authorization, body });
      const [status, answer] = respond(req.method ?? "", req.url ?? "", body);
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

export const stubOidcToken = "stub-oidc-token";

function respond(method: string, path: string, body: unknown): [number, unknown] {
  const url = new URL(path, "http://stub");
  if (url.pathname === "/oidc") {
    // Must match audience in lib/bot.ts; the stub runs without node_modules, so it can't import it.
    return url.searchParams.get("audience") === "devops-bot" ? [200, { value: stubOidcToken }] : [400, {}];
  }
  if (path === "/pull-requests/approvals") {
    return [200, {}];
  }
  if (path === "/renovate/tokens") {
    return [200, { token: "stub-push-token", expiresAt: "2026-01-01T01:00:00Z" }];
  }
  if (method === "DELETE" && path === "/installation/token") {
    return [204, null];
  }
  if (path.endsWith("/git/refs/heads/renovate/moved")) {
    return [422, { message: "Update is not a fast forward" }];
  }
  const base = /^\/repos\/[^/]+\/[^/]+\/compare\/([0-9a-f]+)\.\.\./.exec(path)?.[1];
  if (base) {
    return [200, { merge_base_commit: { sha: base } }];
  }
  if (/^\/repos\/[^/]+\/[^/]+\/git\/(blobs|trees|commits|refs\/heads\/.+)$/.test(path)) {
    return [201, { sha: createHash("sha1").update(path).digest("hex") }];
  }
  if (path === "/repository-dispatches") {
    return [202, { accepted: true, targets: ["pulumi/one", "pulumi/two"] }];
  }
  if (path === "/slack/messages") {
    const channel = (body as { channel?: string } | null)?.channel;
    return channel === forbiddenChannel ? [403, { message: "not allowed to post there" }] : [202, {}];
  }
  if (path === "/releases") {
    const { repo = "example", version = "patch", commit } = (body as { repo?: string; version?: string; commit?: string } | null) ?? {};
    const tag = version.startsWith("v") ? version : "v1.0.0";
    return [
      200,
      {
        repo: `pulumi/${repo}`,
        tag,
        commit: commit ?? "0123456789abcdef0123456789abcdef01234567",
        actionsUrl: `https://github.com/pulumi/${repo}/actions`,
        dryRun: false,
      },
    ];
  }
  if (/^\/repos\/[^/]+\/[^/]+\/commits\/[^/]+\/pulls$/.test(url.pathname)) {
    return [200, [{ number: 42, state: "closed", merged_at: "2026-01-01T00:00:00Z", labels: [{ name: "needs-release/minor" }] }]];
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
