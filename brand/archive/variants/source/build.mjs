import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { faces, typeset, rounded29C } from "./letters.mjs";
import { artwork, filename } from "./art.mjs";
import { weightArt } from "./weight-art.mjs";
import { picks, colors } from "./palettes.mjs";
const here = fileURLToPath(new URL("../", import.meta.url));
const file = (...args) => join(here, ...args);
const source = (name) => readFileSync(file("source", name), "utf8");
const originals = JSON.parse(source("selected.json"));
const list = [];
for (const id of ["01", "10", "26", "28", "29"]) {
  const base = originals[id],
    lets = Object.keys(faces);
  const styles = Object.fromEntries(
    lets.map((key, i) => [key, { ...typeset(base, key), palette: picks[id][i] }])
  );
  list.push({ ...base, styles });
}
const data = { list, faces, colors };
function gallery(name, template, assets) {
  const page = source(template)
    .replace("ASSETS_HERE", () => JSON.stringify(assets))
    .replace("ENGINE_HERE", () => source("art.mjs").replaceAll("export function", "function"));
  writeFileSync(file(name), page);
}
gallery("index.html", "page.tpl", data);
gallery("crossover.html", "crossover.tpl", {
  ...data,
  uncut: JSON.parse(source("uncut.json")),
  list: list.filter(({ id }) => id === "29" || id === "26"),
});
for (const entry of list)
  for (const [letter, style] of Object.entries(entry.styles)) {
    const dir = file("svg", entry.slug);
    mkdirSync(dir, { recursive: true });
    for (const dark of [false, true])
      for (const icon of [false, true]) {
        const args = [data, entry.id, letter, style.palette, dark, icon];
        writeFileSync(join(dir, filename(...args)), artwork(...args) + "\n");
      }
  }

const weights = Array.from({ length: 61 }, (_, i) => i);
const weightKey = (n) => (n === 0 ? "C" : "C" + n);
const weightData = {
  colors: { vermilion: colors.vermilion, clover: colors.clover },
  faces: Object.fromEntries(
    weights.map((n) => [weightKey(n), { title: n ? "Rounded +" + n + "%" : "Rounded" }])
  ),
  list: [
    originals["26"],
    {
      ...originals["29"],
      styles: Object.fromEntries(weights.map((n) => [weightKey(n), rounded29C(n)])),
    },
  ],
};
const weightEngine = ["art.mjs", "weight-art.mjs"]
  .map((name) =>
    source(name)
      .replace(/^import .*?;\n/gm, "")
      .replaceAll("export function", "function")
  )
  .join("\n");
const weightPage = source("weights.tpl")
  .replace("FONT_SAMPLES_HERE", () => source("font-samples.tpl"))
  .replace("WEIGHTS_HERE", () => JSON.stringify(weightData))
  .replace("ARTWORK_HERE", () => weightEngine);
writeFileSync(file("weights.html"), weightPage);
for (const value of ["pinpoint", "crossover", 0, 15, 30, 45, 60]) {
  const folder =
    typeof value === "number"
      ? "29C-" + (value === 0 ? "original" : "plus-" + value)
      : value === "pinpoint"
        ? "26-original"
        : "29-original";
  const dir = file("weights", folder);
  mkdirSync(dir, { recursive: true });
  for (const palette of Object.keys(weightData.colors))
    for (const dark of [false, true])
      for (const icon of [false, true]) {
        const { name, svg } = weightArt(weightData, value, palette, dark, icon, false);
        writeFileSync(join(dir, name), svg + "\n");
      }
}

// The six current choices share the same lettering and palette sources as
// the weight study. The comparison only needs the chosen 29C weight.
const favorites = {
  colors: weightData.colors,
  faces: { C30: weightData.faces.C30 },
  list: [originals["26"], { ...originals["29"], styles: { C30: weightData.list[1].styles.C30 } }],
};
writeFileSync(
  file("favorites.html"),
  source("favorites.tpl")
    .replace("WEIGHTS_HERE", () => JSON.stringify(favorites))
    .replace("ARTWORK_HERE", () => weightEngine)
);
