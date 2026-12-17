import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { rounded29C } from "./letters.mjs";
import { colors } from "./palettes.mjs";
import { weightArt } from "./weight-art.mjs";

// Each mode has a lettering ink followed by the dot or wave color.
const schemes = {
  marigold: ["Marigold", "122343 BF7600", "E6EEFF FFC340"],
  guava: ["Guava", "004543 EF3856", "96F4DC FF748B"],
  wasabi: ["Wasabi", "22272F 719207", "DEE1EB E4FE2D"],
  bluebell: ["Bluebell", "441944 6265F2", "FFC2E2 96A8FF"],
  fuchsia: ["Fuchsia", "201B29 D80095", "F0EAFE FF55CC"],

  rally: ["Rally", "272F9B F05400", "A8B0FF FF9E46"],
  surf: ["Surf", "12489B 009864", "97C6FF 48F5AA"],
  papaya: ["Papaya", "A01157 E05F00", "FF9ED2 FFC04D"],
  crocus: ["Crocus", "13483A 913EEE", "B1F7D8 C08CFF"],
  arcade: ["Arcade", "1148C0 EC2877", "7AC5FF FF84BF"],

  coffee: ["Coffee", "42291F A9683C", "FFE4C8 C48E61"],
  fjord: ["Fjord", "294357 67869C", "EDF7FC 91AEBF"],
  canyon: ["Canyon", "404521 C55539", "D6E4A1 FA8565"],
  heather: ["Heather", "52324E 99688A", "F9E4F0 D499C7"],
  eucalyptus: ["Eucalyptus", "1D4A45 768D3C", "B9F0E7 BADA68"],

  poppy: ["Poppy", "BB172E 25171E", "FF7168 FFF2DD"],
  blueprint: ["Blueprint", "3138E5 10192C", "7E96FF E5F6FF"],
  kingfisher: ["Kingfisher", "00607D E24D1A", "60D9FF FF8F61"],
  peacock: ["Peacock", "7C176A 00899A", "FF9AD9 5DE7F1"],
  comet: ["Comet", "5524C2 AC8300", "B89CFF FFE155"],
};
const here = fileURLToPath(new URL("../", import.meta.url));
const source = (name) => readFileSync(join(here, "source", name), "utf8");
const selected = JSON.parse(source("selected.json"));
const shapes = [
  { id: "pinpoint", label: "26 Original" },
  { id: "crossover", label: "29 Original" },
  { id: 30, label: "29C +30%" },
];
const data = {
  schemes: Object.keys(schemes),
  references: ["vermilion", "clover"],
  shapes,
  colors: { ...schemes, vermilion: colors.vermilion, clover: colors.clover },
  faces: { C30: { title: "Rounded +30%" } },
  list: [selected["26"], { ...selected["29"], styles: { C30: rounded29C(30) } }],
};
for (const [i, palette] of data.schemes.entries()) {
  const folder = join(here, "colorways", String(i + 1).padStart(2, "0") + "-" + palette);
  mkdirSync(folder, { recursive: true });
  for (const { id } of shapes)
    for (const dark of [false, true])
      for (const icon of [false, true]) {
        const { name, svg } = weightArt(data, id, palette, dark, icon, false);
        writeFileSync(join(folder, name), svg + "\n");
      }
}
const pair = (ink) => {
  const [lettering, accent] = ink.split(" ").map((hex) => "#" + hex);
  return { lettering, accent };
};
const paletteFile = Object.entries(schemes).map(([key, [name, light, dark]], i) => ({
  id: String(i + 1).padStart(2, "0"),
  key,
  name,
  light: pair(light),
  dark: pair(dark),
}));
writeFileSync(
  join(here, "colorways", "palettes.json"),
  JSON.stringify(paletteFile, null, 2) + "\n"
);
const engine = ["art.mjs", "weight-art.mjs"]
  .map((name) =>
    source(name)
      .replace(/^import .*?;\n/gm, "")
      .replaceAll("export function", "function")
  )
  .join("\n");
writeFileSync(
  join(here, "colorways.html"),
  source("colorways.tpl")
    .replace("ASSETS_HERE", () => JSON.stringify(data))
    .replace("ENGINE_HERE", () => engine)
);
