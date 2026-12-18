// Same output for the offline SVG downloads and the packaged files.
export function artwork(data, id, letter, palette, dark, icon = false, inline = false) {
  const entry = data.list.find((o) => o.id === id);
  const face = letter === "O" ? entry : entry.styles[letter];
  const inks =
    palette === "original"
      ? [entry.inks[+dark], entry.inks[2 + Number(dark)], entry.inks[+dark]]
      : data.colors[palette][dark ? 2 : 1].split(" ").map((s) => "#" + s);
  let raw = icon ? face.mark : face.lock;
  if (id === "01" && letter === "O" && palette !== "original")
    raw = raw.replace('fill="INK"', 'fill="TONE"');
  const shape = raw
    .replaceAll("INK", inks[0])
    .replaceAll("HUE", inks[1])
    .replaceAll("TONE", inks[2]);
  const label =
    entry.name +
    " · " +
    (letter === "O" ? "Original" : data.faces[letter].title) +
    " · " +
    (palette === "original" ? "Original colors" : data.colors[palette][0]);
  const head = inline
    ? 'aria-hidden="true">'
    : 'role="img" aria-label="portless"><title>portless · ' + label + "</title>";
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' +
    (icon ? "0 0 64 64" : face.box.join(" ")) +
    '" ' +
    head +
    shape +
    "</svg>"
  );
}
export function filename(data, id, letter, palette, dark, icon) {
  const entry = data.list.find((o) => o.id === id);
  const tone = palette === "original" ? "original-colors" : data.colors[palette][0].toLowerCase();
  const design =
    letter === "O"
      ? id + "-" + entry.slug.slice(3) + "-original"
      : id + letter + "-" + entry.slug.slice(3) + "-" + data.faces[letter].title.toLowerCase();
  return (
    "portless-" +
    design +
    "-" +
    tone +
    "-" +
    (icon ? "icon" : "logo") +
    "-" +
    (dark ? "dark" : "light") +
    ".svg"
  );
}
