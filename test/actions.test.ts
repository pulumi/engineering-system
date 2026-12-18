import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getInput, getRequiredInput, setOutput } from "../lib/actions.ts";

test("getInput reads the runner's INPUT_ variable, keeping hyphens", () => {
  const env = { "INPUT_PULL-REQUEST": " 12 \n", INPUT_A_B: "x" };
  assert.equal(getInput("pull-request", env), "12");
  assert.equal(getInput("a b", env), "x");
  assert.equal(getInput("missing", env), "");
});

test("getInput keeps whitespace when asked", () => {
  assert.equal(getInput("text", { INPUT_TEXT: "  indented\n" }, { trim: false }), "  indented\n");
});

test("getRequiredInput refuses a blank input", () => {
  assert.throws(() => getRequiredInput("text", { INPUT_TEXT: "  \n" }, { trim: false }), /text input is required/);
});

test("setOutput survives values with newlines", () => {
  const file = join(mkdtempSync(join(tmpdir(), "actions-test-")), "output");
  writeFileSync(file, "");
  setOutput("token", "a\nb", { GITHUB_OUTPUT: file });
  const [first, ...rest] = readFileSync(file, "utf8").split("\n");
  const delimiter = first?.replace("token<<", "");
  assert.match(delimiter ?? "", /^ghadelimiter_/);
  assert.deepEqual(rest, ["a", "b", delimiter, ""]);
});
