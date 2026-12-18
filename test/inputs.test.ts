import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalFromInputs } from "../actions/approve-pr/main.ts";
import { messageFromInputs, retryFor } from "../actions/slack-message/main.ts";
import type { GetInput } from "../lib/run.ts";

// Like core.getInput over the given values, without the runner's environment.
function inputs(values: Record<string, string>): GetInput {
  return (name, options) => {
    const value = values[name] ?? "";
    if (options?.required && value === "") {
      throw new Error(`Input required and not supplied: ${name}`);
    }
    return options?.trimWhitespace === false ? value : value.trim();
  };
}

const sha = "0123456789abcdef0123456789abcdef01234567";

test("approve-pr sends the number and commit", () => {
  assert.deepEqual(approvalFromInputs(inputs({ "pull-request": "42", commit: sha })), { pullRequest: 42, commit: sha });
});

test("approve-pr refuses a malformed number or commit", () => {
  assert.throws(() => approvalFromInputs(inputs({ "pull-request": "#42", commit: sha })), /pull-request must be/);
  assert.throws(() => approvalFromInputs(inputs({ "pull-request": "42", commit: "abc123" })), /full 40-character SHA/);
});

test("slack-message sends only the inputs that were given, keeping the text's whitespace", () => {
  assert.deepEqual(messageFromInputs(inputs({ channel: "C1", text: "  hi\n" })), { channel: "C1", text: "  hi\n" });
});

test("slack-message refuses blank text", () => {
  assert.throws(() => messageFromInputs(inputs({ channel: "C1", text: "  \n" })), /required.*text/);
});

test("slack-message maps ping, key and cooldown", () => {
  const values = { channel: "C1", text: "hi", key: "deploy", "cooldown-seconds": "0" };
  assert.deepEqual(messageFromInputs(inputs({ ...values, ping: "oncall" })), {
    channel: "C1",
    text: "hi",
    ping: "oncall",
    key: "deploy",
    cooldownSeconds: 0,
  });
  assert.deepEqual(messageFromInputs(inputs({ ...values, ping: "platform" })).ping, { ops: "platform" });
});

test("slack-message refuses a cooldown that isn't whole seconds", () => {
  assert.throws(() => messageFromInputs(inputs({ channel: "C1", text: "hi", "cooldown-seconds": "5m" })), /whole number/);
});

test("slack-message retries only when the cooldown outlasts every retry", () => {
  const message = { channel: "C1", text: "hi" };
  assert.notEqual(retryFor(message), undefined);
  assert.notEqual(retryFor({ ...message, cooldownSeconds: 3600 }), undefined);
  assert.equal(retryFor({ ...message, cooldownSeconds: 0 }), undefined);
  assert.equal(retryFor({ ...message, cooldownSeconds: 30 }), undefined);
  assert.equal(retryFor({ ...message, cooldownSeconds: 150 }), undefined);
});
