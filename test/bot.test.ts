import assert from "node:assert/strict";
import { test } from "node:test";
import { BotAnswer, getBotToken, postToBot } from "../lib/bot.ts";
import { reply, stubHttp } from "./stub.ts";

test("getBotToken explains a job without id-token: write", async () => {
  await assert.rejects(getBotToken({}), /id-token: write/);
});

test("postToBot sends JSON with the token, keeping the base URL's path", async () => {
  const http = stubHttp(reply(202, { queued: true }));
  assert.deepEqual(await postToBot("https://bot.example/base/", "t", "/slack/messages", { a: 1 }, { expect: 202 }, http), { queued: true });
  assert.deepEqual(http.requests, [
    {
      method: "POST",
      url: "https://bot.example/base/slack/messages",
      headers: { Authorization: "Bearer t", "Content-Type": "application/json" },
      body: '{"a":1}',
    },
  ]);
});

test("postToBot reports pulumi-bot's status, message and answer on an unexpected status", async () => {
  const http = stubHttp(reply(409, { message: "waiting on lint", pending: ["lint"] }));
  await assert.rejects(postToBot("https://bot.example", "t", "/x", {}, { expect: 200 }, http), (e: unknown) => {
    assert.ok(e instanceof BotAnswer);
    assert.equal(e.status, 409);
    assert.equal(e.message, "pulumi-bot answered 409: waiting on lint");
    assert.deepEqual(e.body, { message: "waiting on lint", pending: ["lint"] });
    return true;
  });
  await assert.rejects(postToBot("https://bot.example", "t", "/x", {}, { expect: 200 }, stubHttp({ status: 502, retryAfter: undefined, body: "Bad Gateway" })), /answered 502: Bad Gateway/);
});

test("postToBot sends once unless told it may retry", async () => {
  const http = stubHttp(reply(503), reply(200));
  await assert.rejects(postToBot("https://bot.example", "t", "/x", {}, { expect: 200 }, http), /answered 503/);
  assert.equal(http.requests.length, 1);
});

test("postToBot won't send the token over plain http", async () => {
  await assert.rejects(postToBot("http://bot.example", "t", "/x", {}, { expect: 200 }, stubHttp()), /must use https/);
});

test("postToBot takes the expected status as success whatever the body", async () => {
  assert.equal(await postToBot("https://bot.example", "t", "/x", {}, { expect: 202 }, stubHttp({ status: 202, retryAfter: undefined, body: "ok" })), undefined);
});
