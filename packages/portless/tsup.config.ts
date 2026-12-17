import { defineConfig } from "tsup";
import { skillCatalogDefines } from "./skill-catalog.js";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("./package.json", "utf-8"));

export default defineConfig({
  entry: ["src/cli.ts", "src/index.ts"],
  format: ["esm"],
  // TypeScript 7 emits declarations separately via tsconfig.build.json.
  dts: false,
  clean: true,
  shims: true,
  define: {
    __VERSION__: JSON.stringify(pkg.version),
    ...skillCatalogDefines(),
  },
});
