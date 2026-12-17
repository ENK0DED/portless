import { artwork, filename } from "./art.mjs";
// Exports and previews use the same SVG markup for any chosen weight.
export function weightArt(data, percent, palette, dark, icon, inline) {
  const id = percent === "pinpoint" ? "26" : "29";
  const key = typeof percent === "string" ? "O" : percent === 0 ? "C" : "C" + percent;
  const args = [data, id, key, palette, dark, icon];
  const svg = artwork(...args, inline);
  const name =
    typeof percent === "number" && percent !== 0
      ? "portless-29C-rounded-plus-" +
        percent +
        "-" +
        palette +
        "-" +
        (icon ? "icon" : "logo") +
        "-" +
        (dark ? "dark" : "light") +
        ".svg"
      : filename(...args);
  return { svg, name };
}
