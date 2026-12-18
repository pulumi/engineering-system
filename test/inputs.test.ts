import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalFromInputs } from "../actions/approve-pr/main.ts";
import { messageFromInputs } from "../actions/slack-message/main.ts";

const sha = "0123456789abcdef0123456789abcdef01234567";

test("approve-pr sends the number and commit", () => {
  assert.deepEqual(approvalFromInputs({ "INPUT_PULL-REQUEST": "42", INPUT_COMMIT: sha }), { pullRequest: 42, commit: sha });
});

test("approve-pr refuses a malformed number or commit", () => {
  assert.throws(() => approvalFromInputs({ "INPUT_PULL-REQUEST": "#42", INPUT_COMMIT: sha }), /pull-request must be/);
  assert.throws(() => approvalFromInputs({ "INPUT_PULL-REQUEST": "42", INPUT_COMMIT: "abc123" }), /full 40-character SHA/);
});

test("slack-message sends only the inputs that were given", () => {
  assert.deepEqual(messageFromInputs({ INPUT_CHANNEL: "C1", INPUT_TEXT: "  hi\n" }), { channel: "C1", text: "  hi\n" });
});

test("slack-message maps ping, key and cooldown", () => {
  const env = { INPUT_CHANNEL: "C1", INPUT_TEXT: "hi", INPUT_KEY: "deploy", "INPUT_COOLDOWN-SECONDS": "0" };
  assert.deepEqual(messageFromInputs({ ...env, INPUT_PING: "oncall" }), {
    channel: "C1",
    text: "hi",
    ping: "oncall",
    key: "deploy",
    cooldownSeconds: 0,
  });
  assert.deepEqual(messageFromInputs({ ...env, INPUT_PING: "platform" }).ping, { ops: "platform" });
});

test("slack-message refuses a cooldown that isn't whole seconds", () => {
  assert.throws(() => messageFromInputs({ INPUT_CHANNEL: "C1", INPUT_TEXT: "hi", "INPUT_COOLDOWN-SECONDS": "5m" }), /whole number/);
});
