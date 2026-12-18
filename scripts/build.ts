import { build, type Metafile } from "esbuild";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const actions = readdirSync("actions", { withFileTypes: true }).filter((d) => d.isDirectory());
for (const { name } of actions) {
  const { metafile } = await build({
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
    metafile: true,
  });
  writeFileSync(`actions/${name}/dist/licenses.txt`, licenses(metafile));
  console.log(`Built actions/${name}/dist/index.mjs`);
}

// The licence of every package bundled in, as their licences require copies to carry.
function licenses(metafile: Metafile): string {
  const packages = new Set<string>();
  for (const input of Object.keys(metafile.inputs)) {
    const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
    if (match?.[1]) {
      packages.add(match[1]);
    }
  }
  return [...packages]
    .sort()
    .map((dir) => {
      const { name, version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Record<string, string>;
      const file = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
      const text = file ? readFileSync(join(dir, file), "utf8").trim() : `${license} (no licence file in the package)`;
      return `${name}@${version}\n\n${text}\n`;
    })
    .join(`\n${"-".repeat(72)}\n\n`);
}
