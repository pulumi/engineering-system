import assert from "node:assert/strict";
import { test } from "node:test";
import { getBotToken, postToBot } from "../lib/bot.ts";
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

test("postToBot reports pulumi-bot's message on an unexpected status", async () => {
  const http = stubHttp(reply(403, { message: "not allowed here" }));
  await assert.rejects(postToBot("https://bot.example", "t", "/x", {}, { expect: 200 }, http), /answered 403: not allowed here/);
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
