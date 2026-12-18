import * as core from "@actions/core";

export type GetInput = (name: string, options?: core.InputOptions) => string;

export async function run(body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (e) {
    core.setFailed(e instanceof Error ? e.message : String(e));
  }
}
