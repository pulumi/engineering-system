// Bundles each action's main.ts, with its dependencies, into the dist/index.mjs its action.yml runs.
// CI rebuilds and fails if the committed bundles differ, so reviewing the source is enough.
import { build } from "esbuild";
import { readdirSync } from "node:fs";

const actions = readdirSync("actions", { withFileTypes: true }).filter((d) => d.isDirectory());
for (const { name } of actions) {
  await build({
    entryPoints: [`actions/${name}/main.ts`],
    outfile: `actions/${name}/dist/index.mjs`,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    // Some dependencies are CommonJS and call require, which an ES module lacks.
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
    // Drops comments and whitespace, which no one reads in a bundle; keeps names, for stack traces.
    minifyWhitespace: true,
    minifySyntax: true,
    legalComments: "none",
    logLevel: "warning",
  });
  console.log(`Built actions/${name}/dist/index.mjs`);
}
