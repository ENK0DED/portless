import { writeFileSync } from "node:fs";
import { cloverDark, cloverLight, icon, wordmark } from "../packages/portless/src/brand";

const docs = new URL("../apps/docs/", import.meta.url);

for (const [file, svg] of [
  ["public/portless.svg", wordmark(cloverLight)],
  ["public/portless-dark.svg", wordmark(cloverDark)],
  ["src/app/icon.svg", icon],
]) {
  writeFileSync(new URL(file, docs), svg + "\n");
}
