import * as core from "@actions/core";

export type GetInput = (name: string, options?: core.InputOptions) => string;

// Runs an action's body, turning any error into an annotation and a failed step.
export async function run(body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (e) {
    core.setFailed(e instanceof Error ? e.message : String(e));
  }
}
