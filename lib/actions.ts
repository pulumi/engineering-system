// The parts of the GitHub Actions runner protocol these actions use, so they need no npm packages:
// https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";

export type Env = Record<string, string | undefined>;

export interface InputOptions {
  // Default true. Leave false for text whose leading spaces matter, such as Markdown.
  trim?: boolean;
}

export function getInput(name: string, env: Env = process.env, { trim = true }: InputOptions = {}): string {
  const value = env[`INPUT_${name.replaceAll(" ", "_").toUpperCase()}`] ?? "";
  return trim ? value.trim() : value;
}

export function getRequiredInput(name: string, env: Env = process.env, options: InputOptions = {}): string {
  const value = getInput(name, env, options);
  if (value.trim() === "") {
    throw new Error(`The ${name} input is required.`);
  }
  return value;
}

function appendToFile(variable: string, text: string, env: Env): void {
  const path = env[variable];
  if (!path) {
    throw new Error(`The runner set no ${variable}.`);
  }
  appendFileSync(path, text);
}

export function setOutput(name: string, value: string, env: Env = process.env): void {
  const delimiter = `ghadelimiter_${randomUUID()}`;
  appendToFile("GITHUB_OUTPUT", `${name}<<${delimiter}\n${value}\n${delimiter}\n`, env);
}

export function appendSummary(markdown: string, env: Env = process.env): void {
  appendToFile("GITHUB_STEP_SUMMARY", `${markdown}\n`, env);
}

function escapeData(text: string): string {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

export function setSecret(value: string): void {
  console.log(`::add-mask::${escapeData(value)}`);
}

export function error(message: string): void {
  console.log(`::error::${escapeData(message)}`);
}

// Runs an action's body, turning any error into an annotation and a failed step.
export async function run(body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (e) {
    error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  }
}
