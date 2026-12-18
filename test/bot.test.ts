import assert from "node:assert/strict";
import { test } from "node:test";
import { getBotToken, postToBot, tokenFromInputs } from "../lib/bot.ts";
import { json, stubHttp } from "./stub.ts";

const oidcEnv = {
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.example/?api-version=2.0",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
};

test("getBotToken asks GitHub for a devops-bot token", async () => {
  const http = stubHttp(json(200, { value: "oidc-token" }));
  assert.equal(await getBotToken(oidcEnv, http), "oidc-token");
  const url = new URL(http.calls[0]?.url ?? "");
  assert.equal(url.searchParams.get("audience"), "devops-bot");
  assert.equal(url.searchParams.get("api-version"), "2.0");
  assert.deepEqual(http.calls[0]?.init.headers, { Authorization: "Bearer request-token" });
});

test("getBotToken explains a job without id-token: write", async () => {
  await assert.rejects(getBotToken({}, stubHttp()), /id-token: write/);
});

test("tokenFromInputs prefers the token input", async () => {
  const http = stubHttp();
  assert.equal(await tokenFromInputs({ ...oidcEnv, INPUT_TOKEN: "given" }, http), "given");
  assert.equal(http.calls.length, 0);
});

test("tokenFromInputs gets a token when none is given", async () => {
  assert.equal(await tokenFromInputs(oidcEnv, stubHttp(json(200, { value: "minted" }))), "minted");
});

test("postToBot sends JSON with the token, keeping the base URL's path", async () => {
  const http = stubHttp(json(202, { queued: true }));
  const result = await postToBot("https://bot.example/base/", "t", "/slack/messages", { a: 1 }, { expect: 202 }, http);
  assert.deepEqual(result, { queued: true });
  assert.equal(http.calls[0]?.url, "https://bot.example/base/slack/messages");
  assert.equal(http.calls[0]?.init.body, '{"a":1}');
  assert.deepEqual(http.calls[0]?.init.headers, { Authorization: "Bearer t", "Content-Type": "application/json" });
});

test("postToBot reports pulumi-bot's message on an unexpected status", async () => {
  const http = stubHttp(json(403, { message: "not allowed here" }));
  await assert.rejects(postToBot("https://bot.example", "t", "/x", {}, { expect: 200 }, http), /answered 403: not allowed here/);
});

test("postToBot sends once unless told it may retry", async () => {
  const http = stubHttp(json(503, {}), json(200, {}));
  await assert.rejects(postToBot("https://bot.example", "t", "/x", {}, { expect: 200 }, http), /answered 503/);
  assert.equal(http.calls.length, 1);
});

test("postToBot won't send the token over plain http", async () => {
  await assert.rejects(postToBot("http://bot.example", "t", "/x", {}, { expect: 200 }, stubHttp()), /must use https/);
});
