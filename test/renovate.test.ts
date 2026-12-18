import assert from "node:assert/strict";
import { test } from "node:test";
import { describe, entry } from "../scripts/renovate.ts";

test("describe names each upgrade once, whatever number of files pin it", () => {
  const checkout = { depName: "actions/checkout", updateType: "minor", newValue: "v7.1.0" };
  assert.equal(
    describe([checkout, checkout, { depName: "esbuild", updateType: "patch", newValue: "0.28.3" }, { depName: "zizmor", newValue: "1.34.0" }]),
    "Upgrade `actions/checkout` to v7.1.0, `esbuild` to 0.28.3 and `zizmor` to 1.34.0",
  );
});

test("describe gives a digest update its short digest", () => {
  assert.equal(describe([{ depName: "jdx/mise-action", updateType: "digest", newValue: "v5.6.2", newDigestShort: "1a2b3c4" }]), "Upgrade `jdx/mise-action` to 1a2b3c4");
});

test("describe says when the lock file was refreshed", () => {
  assert.equal(describe([{ updateType: "lockFileMaintenance" }]), "Refresh the npm lock file");
  assert.equal(describe([{ depName: "typescript", newValue: "7.0.3" }, { updateType: "lockFileMaintenance" }]), "Upgrade `typescript` to 7.0.3 and refresh the npm lock file");
  assert.equal(
    describe([{ depName: "typescript", newValue: "7.0.3" }, { depName: "esbuild", newValue: "0.28.3" }, { updateType: "lockFileMaintenance" }]),
    "Upgrade `typescript` to 7.0.3 and `esbuild` to 0.28.3, and refresh the npm lock file",
  );
});

test("describe refuses an empty list", () => {
  assert.throws(() => describe([]), /no upgrades/);
});

test("entry names the file from the body and writes YAML changie reads", () => {
  const a = entry('Upgrade `x` to "1"', new Date("2026-12-18T00:00:00Z"));
  assert.match(a.name, /^Dependencies-[0-9a-f]{12}\.yaml$/);
  assert.equal(a.content, 'kind: Dependencies\nbody: "Upgrade `x` to \\"1\\""\ntime: 2026-12-18T00:00:00.000Z\n');
  assert.equal(entry('Upgrade `x` to "1"', new Date()).name, a.name);
  assert.notEqual(entry("Upgrade `y` to 2", new Date()).name, a.name);
});

