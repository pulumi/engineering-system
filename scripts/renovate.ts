// Writes the changelog entry for a Renovate branch (renovate.json5).
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Upgrade {
  depName?: string;
  updateType?: string;
  newValue?: string;
  newVersion?: string;
  newDigestShort?: string;
}

export const kind = "Dependencies";
const unreleased = ".changes/unreleased";

export function describe(upgrades: Upgrade[]): string {
  const moved = new Set<string>();
  let lockFile = false;
  for (const u of upgrades) {
    if (u.updateType === "lockFileMaintenance") {
      lockFile = true;
      continue;
    }
    if (!u.depName) {
      continue;
    }
    const to = u.updateType === "digest" ? u.newDigestShort : u.newValue || u.newVersion;
    moved.add(to ? `\`${u.depName}\` to ${to}` : `\`${u.depName}\``);
  }
  const names = [...moved];
  const last = names.pop();
  const upgrade = last && `Upgrade ${names.length > 0 ? `${names.join(", ")} and ${last}` : last}`;
  if (upgrade && lockFile) {
    return `${upgrade}${names.length > 0 ? "," : ""} and refresh the npm lock file`;
  }
  const sentence = upgrade ?? (lockFile ? "Refresh the npm lock file" : undefined);
  if (!sentence) {
    throw new Error("Renovate listed no upgrades.");
  }
  return sentence;
}

// The entry's file name comes from its body, so a rerun on the same branch rewrites the same file.
export function entry(body: string, time: Date): { name: string; content: string } {
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 12);
  return {
    name: `${kind}-${hash}.yaml`,
    content: `kind: ${kind}\nbody: ${JSON.stringify(body)}\ntime: ${time.toISOString()}\n`,
  };
}

if (import.meta.main) {
  const data = process.env.RENOVATE_POST_UPGRADE_COMMAND_DATA_FILE;
  if (!data) {
    throw new Error("RENOVATE_POST_UPGRADE_COMMAND_DATA_FILE is not set: Renovate runs this (renovate.json5).");
  }
  const { name, content } = entry(describe(JSON.parse(readFileSync(data, "utf8")) as Upgrade[]), new Date());
  writeFileSync(join(unreleased, name), content);
  console.log(`Wrote ${join(unreleased, name)}`);
}
