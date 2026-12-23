import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalFromInputs, waitFromInputs } from "../actions/approve-pr/main.ts";
import { dispatchFromInputs } from "../actions/repository-dispatch/main.ts";
import { messageFromInputs, retryFor } from "../actions/slack-message/main.ts";
import type { GetInput } from "../lib/run.ts";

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

test("approve-pr sends the number and commit, SHA-1 or SHA-256", () => {
  assert.deepEqual(approvalFromInputs(inputs({ "pull-request": "42", commit: sha })), { pullRequest: 42, commit: sha });
  const sha256 = "9a3b3365c8df4dcb2f8840248ede4ce3d82deda108430a1aa0c04975d1d701c3";
  assert.deepEqual(approvalFromInputs(inputs({ "pull-request": "42", commit: sha256 })), { pullRequest: 42, commit: sha256 });
});

test("approve-pr waits whole minutes, from 0 to 60", () => {
  assert.equal(waitFromInputs(inputs({ "wait-minutes": "15" })), 900_000);
  assert.equal(waitFromInputs(inputs({ "wait-minutes": "0" })), 0);
  for (const bad of ["", "1.5", "-1", "61", "soon"]) {
    assert.throws(() => waitFromInputs(inputs({ "wait-minutes": bad })), /wait-minutes must be/, bad);
  }
});

test("approve-pr refuses a malformed number or commit", () => {
  assert.throws(() => approvalFromInputs(inputs({ "pull-request": "#42", commit: sha })), /pull-request must be/);
  assert.throws(() => approvalFromInputs(inputs({ "pull-request": "42", commit: "abc123" })), /full SHA-1 or SHA-256/);
  assert.throws(() => approvalFromInputs(inputs({ "pull-request": "42", commit: `${sha}0` })), /full SHA-1 or SHA-256/);
});

test("repository-dispatch sends the event and its payload", () => {
  assert.deepEqual(dispatchFromInputs(inputs({ event: "released", payload: '{"version": "1.2.3"}' })), { event: "released", payload: { version: "1.2.3" } });
  assert.deepEqual(dispatchFromInputs(inputs({ event: "released", payload: "{}" })), { event: "released", payload: {} });
});

test("repository-dispatch refuses a missing event or a payload that isn't a JSON object", () => {
  assert.throws(() => dispatchFromInputs(inputs({ payload: "{}" })), /required.*event/);
  for (const bad of ["", "version=1.2.3", '"1.2.3"', "[]", "null"]) {
    assert.throws(() => dispatchFromInputs(inputs({ event: "released", payload: bad })), /payload must be a JSON object/, bad);
  }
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
  assert.notEqual(retryFor({ ...message, cooldownSeconds: 151 }), undefined);
});
