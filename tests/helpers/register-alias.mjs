import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = path.resolve(import.meta.dirname, "../..");
const srcRoot = path.join(repoRoot, "src");

function resolveTsTarget(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.tsx"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return pathToFileURL(candidate).href;
    }
  }
  return pathToFileURL(`${basePath}.ts`).href;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const target = path.join(srcRoot, specifier.slice(2));
      return nextResolve(resolveTsTarget(target), context);
    }
    if (specifier === "server-only") {
      return { url: "data:text/javascript,", shortCircuit: true };
    }
    if (/^next\/[\w-]+$/.test(specifier)) {
      return nextResolve(`${specifier}.js`, context);
    }
    if (specifier === "viem") {
      return nextResolve(
        pathToFileURL(
          path.join(repoRoot, "node_modules/viem/_esm/index.js")
        ).href,
        context
      );
    }
    return nextResolve(specifier, context);
  },
});
