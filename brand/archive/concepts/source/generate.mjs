import { crossover } from "./crossover.mjs";
// portless • vector studies. All lettering and symbols drawn here, no font dependency.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
const here = fileURLToPath(new URL("../", import.meta.url));
const out = join(here, "svg");
const n = (v) => Math.round(v * 1000) / 1000;
const ink = "INK",
  a = "HUE",
  b = "TONE";
const fill = (col) => ' fill="' + col + '"';
const p = (d, c = ink) => "<path" + fill(c) + ' fill-rule="evenodd" d="' + d + '"/>';
const r = (x, y, w, h, rx = 0, c = ink) =>
  "<rect" +
  fill(c) +
  ' x="' +
  x +
  '" y="' +
  y +
  '" width="' +
  w +
  '" height="' +
  h +
  '" rx="' +
  rx +
  '"/>';
const dot = (x, y, r, c = ink) =>
  "<circle" + fill(c) + ' cx="' + x + '" cy="' + y + '" r="' + r + '"/>';
const line = (d, w, c = ink, end = "round", edge = end == "round" ? "round" : "miter") =>
  '<path fill="none" stroke="' +
  c +
  '" stroke-width="' +
  w +
  '" stroke-linecap="' +
  end +
  '" stroke-linejoin="' +
  edge +
  '" d="' +
  d +
  '"/>';
const g = (tr, s) => '<g transform="' + tr + '">' + s + "</g>";
const at = (x, y, s, k = 1, l = k) =>
  g(
    "translate(" +
      n(x) +
      " " +
      n(y) +
      ")" +
      (k == 1 && l == 1 ? "" : " scale(" + n(k) + " " + n(l) + ")"),
    s
  );
const rot = (ang, s, x = 32, y = 32) => g("rotate(" + ang + " " + x + " " + y + ")", s);
const ring = (x, y, rad, sw, c = ink) =>
  '<circle cx="' +
  x +
  '" cy="' +
  y +
  '" r="' +
  rad +
  '" stroke="' +
  c +
  '" stroke-width="' +
  sw +
  '" fill="none"/>';
const circle = (x, y, R) =>
  "M" +
  (x - R) +
  " " +
  y +
  "a" +
  R +
  " " +
  R +
  " 0 1 0 " +
  2 * R +
  " 0a" +
  R +
  " " +
  R +
  " 0 1 0 " +
  -2 * R +
  " 0Z";
const solid = (s, c) => s.replaceAll(ink, c);
const sym = (s, amt) => Array.from({ length: amt }, (_, i) => rot((360 * i) / amt, s)).join("");
// Nominal baseline 48, x-height 36. Separate drawings keep the optical corrections.
const sans = {
  p: [
    36,
    p(
      "M0 12H9.4V16.8Q13 11.1 20.5 11.1C30.2 11.1 36.6 18.5 36.6 30C36.6 41.5 30.2 48.9 20.5 48.9Q13.4 48.9 9.8 43.8V60H0ZM9.4 30C9.4 36.8 12.5 41 18.2 41C23.8 41 26.9 36.8 26.9 30S23.8 19 18.2 19C12.5 19 9.4 23.2 9.4 30Z"
    ),
  ],
  o: [
    37,
    p(
      "M18.5 11.1C29.7 11.1 37 18.6 37 30S29.7 48.9 18.5 48.9S0 41.4 0 30S7.3 11.1 18.5 11.1ZM18.5 19C12.9 19 9.8 23.2 9.8 30S12.9 41 18.5 41S27.2 36.8 27.2 30S24.1 19 18.5 19Z"
    ),
  ],
  r: [21, p("M0 12H9.3V18.8C11.3 13.5 15.6 11.2 21.3 11.8V21.2C13.8 20.5 9.8 23.2 9.8 30.6V48H0Z")],
  t: [
    22,
    p(
      "M5 3.5H14.6V12H22V19.6H14.6V35.7Q14.6 40.2 19.1 40.2H22V48H16C8.6 48 5 44.4 5 37V19.6H0V12H5Z"
    ),
  ],
  l: [9.8, r(0, 0, 9.8, 48)],
  e: [
    35.8,
    p(
      "M35.8 32.8H9.6C10 38.6 13.3 41.7 18.5 41.7Q24.3 41.7 26.2 37.6H35.4C33.5 44.7 27.3 48.9 18.4 48.9C7.2 48.9 0 41.5 0 30.1S7.4 11.1 18.1 11.1C29.5 11.1 36.7 19 35.8 32.8ZM9.8 26.5H26.3Q25.4 18.3 18.1 18.3Q11.1 18.3 9.8 26.5Z"
    ),
  ],
  s: [
    32.4,
    p(
      "M0 36.8H9.5Q10.1 42.2 16.8 42.2Q22.9 42.2 22.9 38.2C22.9 31.7 1.1 36.7 1.1 22.5C1.1 15.5 7.1 11.1 16.2 11.1C25.6 11.1 31 15.5 31.6 22.5H22.5Q21.7 17.8 16 17.8Q10.4 17.8 10.4 21.6C10.4 28 32.4 23.1 32.4 37.2C32.4 44.4 26.1 48.9 16.4 48.9C6.5 48.9 0.6 44.1 0 36.8Z"
    ),
  ],
};
const geo = {
  p: [
    38,
    p(
      "M0 12H9.5V16.2Q13.4 11 21.2 11A17.2 19 0 0 1 21.2 49Q13.6 49 9.5 43.8V60H0Z" +
        circle(19, 30, 10.1)
    ),
  ],
  o: [38, p(circle(19, 30, 19) + circle(19, 30, 10.1))],
  r: [21, p("M0 12H9.2V17Q12.7 11.5 20.9 11.5V21C13.8 21 9.5 24.7 9.5 32V48H0Z")],
  t: [23, p("M0 12H5V2.5H14.5V12H23V20.4H14.5V34Q14.5 40 20.6 40H23V48H18Q5 48 5 35V20.4H0Z")],
  l: [9.5, r(0, 0, 9.5, 48)],
  e: [
    36.8,
    p(
      "M36.6 33.2H9.3C10.5 38 14.4 41 19.2 41Q25 41 28 36.1L35.8 39.9Q30.5 49 19 49C8 49 0 40.8 0 30C0 19.4 8.1 11 18.8 11C30 11 38.6 20.8 36.6 33.2ZM9.6 26.3H27.7Q25.5 18.8 18.7 18.8Q11.7 18.8 9.6 26.3Z"
    ),
  ],
  s: [31, at(0, 0, sans.s[1], 0.957, 1)],
};
const block = {
  p: [
    35,
    p(
      "M0 12H23Q35 12 35 24V36Q35 48 23 48H10V60H0ZM10 20.5V39.5H20Q25 39.5 25 34.5V25.5Q25 20.5 20 20.5Z"
    ),
  ],
  o: [
    35,
    p(
      "M13 11.5H22Q35 11.5 35 24.5V35.5Q35 48.5 22 48.5H13Q0 48.5 0 35.5V24.5Q0 11.5 13 11.5M14.4 20Q10 20 10 24.5V35.5Q10 40 14.4 40H20.6Q25 40 25 35.5V24.5Q25 20 20.6 20Z"
    ),
  ],
  r: [22, p("M0 48V25Q0 12 13 12H22V21H15Q10 21 10 26V48Z")],
  t: [20, p("M0 3H10V12H20V20.5H10V35Q10 39.5 14.5 39.5H20V48H12Q0 48 0 36Z")],
  l: [10, r(0, 0, 10, 48)],
  e: [
    34,
    p(
      "M34 33H10V36Q10 41 15 41H21Q25 41 25 37H34Q34 48.5 22 48.5H13Q0 48.5 0 35.5V24.5Q0 11.5 13 11.5H21Q34 11.5 34 24.5ZM10 26.5H24.5V24Q24.5 19 20 19H15Q10 19 10 24Z"
    ),
  ],
  s: [
    32,
    p(
      "M0 37H9.5Q9.5 41.2 13.7 41.2H19.2Q22.6 41.2 22.6 38Q22.6 35.4 19.7 35L10 33.6Q.5 32.3 .5 23V22Q.5 11.5 12 11.5H20.5Q31.8 11.5 31.8 23H22.5Q22.5 18.8 18.1 18.8H13.6Q10 18.8 10 22Q10 24.6 13 25L22.5 26.4Q32 27.6 32 37.1V38Q32 48.5 20.5 48.5H12Q0 48.5 0 37Z"
    ),
  ],
};
function pen(w = 7, end = "round") {
  const h = w / 2,
    k = 18.5 - h,
    f = (d) => line(d, w, ink, end);
  return {
    p: [37, f("M" + h + " " + (60 - h) + "V" + (12 + h)) + ring(18.5, 30, k, w)],
    o: [37, ring(18.5, 30, k, w)],
    r: [
      20,
      f(
        "M" +
          h +
          " " +
          (48 - h) +
          "V" +
          (12 + h) +
          "M" +
          h +
          " 31Q" +
          h +
          " " +
          (12 + h) +
          " " +
          (21 - h) +
          " " +
          (12 + h)
      ),
    ],
    t: [
      21,
      f(
        "M7.5 " +
          (2 + h) +
          "V34Q7.5 " +
          (48 - h) +
          " " +
          (21 - h) +
          " " +
          (48 - h) +
          "M" +
          h +
          " " +
          (13 + h) +
          "H" +
          (21 - h)
      ),
    ],
    l: [w, f("M" + h + " " + h + "V" + (48 - h))],
    e: [
      36,
      f(
        "M" +
          (35 - h) +
          " 39C26 49 " +
          h +
          " 47 " +
          h +
          " 30C" +
          h +
          " 10 " +
          (36 - h) +
          " 10 " +
          (36 - h) +
          " 29.5H" +
          (h + 1)
      ),
    ],
    s: [
      29,
      f(
        "M24.6 19C21.5 13.6 4.2 13 4.2 22.4C4.2 32.1 25.3 27.2 25.3 37.1C25.3 46.5 8.3 47.1 3.8 40.1"
      ),
    ],
  };
}
const flare = {
  p: [
    38,
    p(
      "M0 14L14 10V17Q18 10.5 24.5 10.5C33 10.5 38.6 17.9 38.6 28.5C38.6 41 31.2 49 21 49Q17 49 14 47V51Q14 58 20 59V60H0V59Q4 58 4 52V23Q4 17 0 15ZM14 38Q14 46 20 46C25 46 28 40 28 29C28 19.9 25.6 15.5 21 15.5Q17 15.5 14 20Z"
    ),
  ],
  o: [
    36,
    p(
      "M18 10.5C29.4 10.5 36 18.2 36 29.5S29 49 18 49S0 41.1 0 30S7.2 10.5 18 10.5M17 13.5C12.8 13.5 10.5 18.5 10.5 28C10.5 40 13.7 46 19 46Q25.5 46 25.5 32C25.5 19 22.5 13.5 17 13.5Z"
    ),
  ],
  r: [
    28,
    p(
      "M0 14L14 10V19C16 14 19 10.5 23.4 10.5Q29 10.5 29 16Q29 20 25 21C20 22 19 15 16 19Q14 21 14 26V39Q14 46 20 47V48H0V47Q4 46 4 40V23Q4 17 0 15Z"
    ),
  ],
  t: [23, p("M0 14Q8 10 12 2H14V12H23V16H14V36Q14 47 23 41L24 42Q21 49 13 49Q4 49 4 39V16H0Z")],
  l: [18, p("M0 3L14 -1V39Q14 46 18 47V48H0V47Q4 46 4 40V12Q4 6 0 4Z")],
  e: [
    33,
    p(
      "M33 26H10C10 39 22 47 32 35L33 36Q29 49 17 49C7 49 0 41.8 0 30C0 19 7 10.5 18 10.5Q32 10.5 33 26ZM10 23H23Q23 13.4 17 13.4Q11 13.4 10 23Z"
    ),
  ],
  s: [
    27,
    p(
      "M25 12L25.5 22H24C21 11 8 11 8 18C8 25 27.5 25 27.5 37C27.5 46 19 52 1 47L0 36H1.5C6 50 20 48 20 41C20 34 1 34 1 22C1 14 9 8 25 12Z"
    ),
  ],
};
const caps = {
  p: [36, p("M0 3H22L36 16V25L24 36H10V48H0ZM10 12V27H20L26 22V18L20 12Z")],
  o: [38, p("M11 3H27L38 14V37L27 48H11L0 37V14ZM14 12L10 16V35L14 39H24L28 35V16L24 12Z")],
  r: [39, p("M0 3H27L36 12V24L28 32L39 48H27L17 33H10V48H0ZM10 12V24H23L26 21V15L23 12Z")],
  t: [34, p("M0 3H34V12H22V48H12V12H0Z")],
  l: [31, p("M0 3H10V39H31V48H0Z")],
  e: [32, p("M0 3H32V12H10V21H29V30H10V39H32V48H0Z")],
  s: [
    34,
    p(
      "M0 12L9 3H26L34 11V17H24V14L22 12H12L10 14V18L13 21H26L34 29V40L26 48H8L0 40V34H10V37L12 39H22L24 37V33L21 30H8L0 22Z"
    ),
  ],
};
function pixel() {
  const grid = {
    p: ["11110", "11011", "11011", "11011", "11110", "11000", "11000"],
    o: ["01110", "11011", "11011", "11011", "01110"],
    r: ["11011", "11100", "11000", "11000", "11000"],
    t: ["0110", "1111", "0110", "0110", "0110", "0011"],
    l: ["11", "11", "11", "11", "11", "11", "11"],
    e: ["01110", "11011", "11111", "11000", "01111"],
    s: ["01111", "11000", "01110", "00011", "11110"],
  };
  return Object.fromEntries(
    Object.entries(grid).map(([key, rows]) => [
      key,
      [
        rows[0].length * 6,
        p(
          rows
            .map((row, i) =>
              Array.from(
                row.matchAll(/1+/g),
                (m) =>
                  "M" +
                  m.index * 6 +
                  " " +
                  (48 + 7 * (i - (key == "p" ? 5 : rows.length))) +
                  "h" +
                  m[0].length * 6 +
                  "v7h-" +
                  m[0].length * 6 +
                  "Z"
              ).join("")
            )
            .join("")
        ),
      ],
    ])
  );
}
const faces = { sans, geo, block, flare, caps, pixel: pixel(), soft: pen(8.2), wire: pen(6.6) };
function set(face = "sans", opt = {}) {
  let x = 0,
    svg = "",
    pos = [];
  const f = faces[face],
    track =
      opt.track ??
      { sans: 4.7, geo: 4, soft: 5.7, wire: 6.4, block: 5, flare: 1, caps: 5, pixel: 6 }[face],
    tilt = opt.tilt || 0;
  const pair =
    face == "flare"
      ? [1.55, 1.65, 3, 1, 1.55, 1.9, 2.25]
      : face == "caps"
        ? [4, 5, 2.4, 4, 4, 4, 4]
        : face == "pixel"
          ? [6, 6, 6, 6, 6, 6, 6]
          : face == "block"
            ? [5, 5, 4, 5, 5, 5, 4]
            : [
                track - 0.9,
                track + 0.5,
                track - 2.6,
                track + 0.6,
                track + 0.4,
                track - 1,
                track - 1.6,
              ];
  for (let i = 0; i < 8; i++) {
    let [w, shape] = opt.ch?.[i] || f["portless"[i]];
    pos.push(x);
    svg += at(x, 0, opt.color && i >= opt.color ? solid(shape, a) : shape);
    x += w + (i < 7 ? (opt.space?.[i] ?? pair[i]) : 0);
  }
  if (opt.extra) svg += opt.extra(pos, x);
  if (tilt) svg = g("matrix(1 0 " + -tilt + " 1 " + n(tilt * 48) + " 0)", svg);
  return { svg, w: x + tilt * 39, pos, face };
}

// Light and dark foreground inks, accent and secondary inks.
const palettes = {
  ink: ["151619", "F5F5F3", "151619", "F5F5F3", "52565B", "B8BEC4"],
  azure: ["101D31", "F0F6FF", "095CE8", "6CA4FF", "073A9A", "B1D2FF"],
  pool: ["092C31", "EDFFF9", "008375", "39E9C0", "075458", "86FAE4"],
  flare: ["1C191A", "FFF7F2", "D43B0D", "FF7043", "A52A10", "FFAD7E"],
  plum: ["201832", "F7F1FF", "6F35DC", "B399FF", "4331AA", "DDD0FF"],
  ocean: ["082444", "F0F8FD", "0674A0", "53D5FF", "163E73", "9FE6FF"],
  royal: ["18193A", "F4F4FF", "4341DC", "888BFF", "282692", "BFBFFF"],
  red: ["23171A", "FFF5F6", "D91B3D", "FF607D", "971438", "FFABAF"],
  fern: ["162921", "F1FFF6", "118149", "4DDD86", "1D5136", "ACF6CD"],
};
const collection = [];
function add(name, idea, colors, mark, word, scale = 1, gap = 13) {
  const id = String(collection.length + 1).padStart(2, "0");
  const slug = id + "-" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const type = typeof word == "string" ? set(word) : word;
  const m = scale * 64,
    y = type.face === "caps" ? 26 : 28;
  const combo = at(0, y - m / 2, mark, scale) + at(m + gap, 0, type.svg);
  const box = type.box || [-2, -7, n(m + gap + type.w + 5), 72];
  collection.push({ id, slug, name, idea, colors, mark, lock: type.lock || combo, box });
}
// 01. The stem extends below the loop. The open tail leads toward one endpoint.
add(
  "Loopback",
  "A return path draws a lowercase p around one blue endpoint. The traffic stays on this machine.",
  "azure",
  p(
    "M6 62V27C6 12 16.9 2 32 2C47.5 2 58 12.6 58 27C58 41.5 47.2 52 32 52H24V40H32C40.2 40 45.5 34.6 45.5 27C45.5 19.3 40 14 32 14C24 14 18.5 19.4 18.5 27V55Z"
  ) + dot(32, 27, 7.2, a),
  set("geo", { track: 3.85 }),
  1.05,
  9
);
// 02. Three lanes curve onto one shared edge.
add(
  "Confluence",
  "Three local servers share a single entrance. The two outside lanes fold into the middle one.",
  "ink",
  p(
    "M3 5H18Q26 5 31 12L37 20Q39 23 43 23H61V31H41Q33 31 28 24L22 16Q20 13 16 13H3Z M3 51H16Q20 51 22 48L28 40Q33 33 41 33H61V41H43Q39 41 37 44L31 52Q26 59 18 59H3Z"
  ) + p("M3 26H20L25 32L20 38H3Z"),
  set("sans", { tilt: 0.12, track: 4.2 }),
  1,
  11
);
// 03. Offset arches make the negative space itself a doorway.
add(
  "Front door",
  "Every app gets a front door. The nested arches put the HTTPS proxy in front of the service.",
  "royal",
  p("M4 59V30A28 28 0 0 1 60 30V59H49V30A17 17 0 0 0 15 30V59Z", a) +
    p("M21 59V30A11 11 0 0 1 43 30V59H34V31A2 2 0 0 0 30 31V59Z"),
  set("block"),
  1.02,
  10
);
// 04. Slash cuts through the port delimiter.
add(
  "Strike the colon",
  "The slash cancels the colon in localhost:3000. That leaves only the readable name.",
  "flare",
  p(
    "M43.027 18.733L25.331 23.976A12 12 0 1 1 43.027 18.733Z M20.973 45.267L38.669 40.024A12 12 0 1 1 20.973 45.267Z"
  ) + p("M5 32L59 16L59 30L5 46Z", a),
  set("sans", { track: 4.25 }),
  1.02,
  6
);
// 05. A double-back folded path, with a different ink for the reverse side.
add(
  "Hairpin",
  "One request goes out to a local process and comes back along the same route.",
  "pool",
  p("M3 19L17 5H42C54 5 62 13 62 25Q62 34 55 41L37 59H16L43 32C50 25 47 19 39 19Z", a) +
    p("M3 23H24L31 30L20.5 40.5Z", b),
  set("geo", { tilt: 0.195 }),
  1,
  10
);
// 06. A classic house number plate cut out of the localhost roof.
add(
  "Home address",
  "The return arrow is cut straight out of the house. Local requests find their way home.",
  "ink",
  p("M4 28L32 4L60 28V58H38V43H47V35H30V28L16 39L30 50V58H4Z"),
  set("flare", { track: 1 }),
  0.95,
  9
);
// 07. A rooted tree whose minor branch bends back into the main stem.
add(
  "Worktree",
  "Two checkouts of the same app branch off into separate hostnames. The lower dot is their common root.",
  "fern",
  line("M16 50V18M16 45C16 26 48 40 48 18", 8) +
    dot(16, 12, 9) +
    dot(48, 12, 9, a) +
    dot(16, 52, 9),
  set("soft"),
  1.04,
  7
);
// 08. Beacon. Rays end on opposing bearings, like the tips of the original harbor signal.
add(
  "Beacon",
  "The lighthouse gives a changing set of local ports one fixed point of reference.",
  "ocean",
  p("M22 15L32 4L42 15V18H22ZM24 23H40L45 50H19Z M12 55H52L58 62H6Z M30 29H34V41H30Z") +
    p("M2 13L17 19V24L2 28ZM62 13L47 19V24L62 28Z", a),
  set("flare"),
  1.02,
  10
);
// 09. Three parallel names under a shared suffix.
add(
  "Stack",
  "The layers represent services in a Compose project. They share a suffix and each gets its own URL.",
  "plum",
  p("M2 19L32 3L62 19L32 35Z M21 19L32 13L43 19L32 25Z", a) +
    p("M2 32L10 28L32 40L54 28L62 32L32 48Z", b) +
    p("M2 45L10 41L32 53L54 41L62 45L32 61Z"),
  set("geo", { track: 5 }),
  0.97,
  13
);
// 10. Two halves of a connection in negative space.
add(
  "Unplug",
  "The prongs pull free of a socket. A saved URL survives when the server changes ports.",
  "flare",
  rot(
    -44,
    p("M16 36H48V42Q48 53 37 55V62H27V55Q16 53 16 42Z") +
      p("M16 23V19Q16 9 27 7V2H37V7Q48 9 48 19V23ZM21 23H28V32H21ZM36 23H43V32H36Z", a)
  ),
  set("block", { tilt: 0.13 }),
  1.05,
  6
);
// 11. Fork in perspective. A negative chevron sits between the two branches.
add(
  "Junction",
  "The shared stem branches into two paths, like /api and /web under the same hostname.",
  "azure",
  p("M4 5L28 19V59L4 45V31L17 38V26L4 18Z") + p("M60 5L36 19V59L60 45V31L47 38V26L60 18Z", a),
  set("caps"),
  1.09,
  13
);
// 12. A location marker floats over a short baseline.
add(
  "Place name",
  "The pin for a named destination opens into a p. A short line underneath marks a fixed address.",
  "red",
  p(
    "M32 2C18 2 8 11 8 24C8 35 17 42 21 45V24A11 11 0 1 1 32 35H27V49L32 53C45 44 56 36 56 24C56 11 46 2 32 2Z",
    a
  ) + r(20, 56, 24, 6, 3),
  set("geo", { track: 4.1 }),
  1,
  6
);
// 13. Two routing lanes with separate terminals.
add(
  "Switchboard",
  "Two paths meet without crossing. A diagonal gap keeps the routes to different apps distinct.",
  "ink",
  p(
    "M4 58V22A18 18 0 0 1 22 4H59L47 16H23A7 7 0 0 0 16 23V46ZM60 6V42A18 18 0 0 1 42 60H5L17 48H41A7 7 0 0 0 48 41V18Z"
  ) + p("M21 43V31Q21 21 31 21H43L21 43ZM43 25V33Q43 43 33 43H25Z"),
  set("block"),
  0.95,
  11
);
// 14. Wide lined globe. Its equator opens to become an address line.
add(
  "Local world",
  "A web globe narrows into one outgoing line. The web address looks familiar even on localhost.",
  "ocean",
  p(
    "M59 21H49Q46 14 40 10Q43 15 44 21H36Q34 12 31 9Q27 14 26 21H18Q19 15 22 10Q16 14 13 21H3Q10 2 31 2Q52 2 59 21ZM3 43H13Q16 50 22 54Q19 49 18 43H26Q27 50 31 55Q34 52 36 43H44Q43 49 40 54Q46 50 49 43H59Q52 62 31 62Q10 62 3 43Z"
  ) +
    r(2, 27, 43, 10, 5, a) +
    dot(56, 32, 5.6, a),
  set("wire"),
  0.98,
  12
);
// 15. Nested perspectives.
add(
  "Throughway",
  "Looking down a tunnel, the public entrance and the local exit line up.",
  "plum",
  p("M4 3L60 12V52L4 61ZM13 14V50L52 45V19Z") + p("M19 20L47 23V41L19 44Z M26 27V37L41 36V28Z", a),
  set("sans", { track: 4.1, tilt: 0.095 }),
  1,
  10
);

// 16. Angle brackets enclose one local dot. Diagonal terminals share an angle.
add(
  "Dot local",
  "Two code brackets hold a single domain separator. The dot is the whole address in miniature.",
  "azure",
  p("M2 25L22 7V22L11 32L22 42V57L2 39ZM62 25L42 7V22L53 32L42 42V57L62 39Z") + dot(32, 32, 7.5, a),
  set("sans", { track: 4.7 }),
  0.99,
  13
);
// 17. A two-layer paper dart.
add(
  "Dispatch",
  "A folded request heads directly to its destination. The narrow fold mirrors the slant of the lettering.",
  "royal",
  p("M2 27L62 4L43 59L29 37L52 14L23 32Z", a) + p("M20 38L38 27L26 40L26 53L20 58Z"),
  set("block", { tilt: 0.23 }),
  1.05,
  9
);
// 18. The abbreviated loopback address, hand-lettered over a shallow incline.
const numbers =
  p(
    "M2 20L11 12H18V51H10V23L2 29Z M22 23Q22 11 33 11Q44 11 44 22V25Q44 31 37 36L31 43H44V51H21V44L33 31Q37 27 37 23Q37 18 33 18Q29 18 29 23V26H22Z"
  ) + p("M44 12H65V20L55 51H46L56 20H44Z", a);
add(
  "Local 127",
  "The opening digits of 127.0.0.1 are a small nod to the address most developers know by heart.",
  "red",
  g("matrix(.96 -.14 0 1 .5 5)", numbers),
  set("sans", { tilt: 0.11, track: 3.85 }),
  1.04,
  12
);
// 19. The hull encloses containers and comes to a single point.
add(
  "Container ship",
  "The proxy carries an entire Compose project. Each container keeps its own destination.",
  "ocean",
  p("M2 36H62L51 53C45 56 39 55 32 51Q21 58 11 53Z") +
    r(8, 21, 13, 11, 1.3, a) +
    r(25, 21, 13, 11, 1.3, a) +
    r(42, 21, 13, 11, 1.3, a) +
    r(25, 6, 13, 11, 1.3, b) +
    p("M8 57Q20 61 32 55Q44 61 56 57V61Q44 65 32 60Q20 65 8 61Z", a),
  set("block"),
  1,
  12
);
// 20. A homing swift drawn with three custom curves.
add(
  "Homing swift",
  "A returning swift always finds home. The two tail feathers suggest parallel routes back to localhost.",
  "ink",
  p(
    "M2 21Q19 22 31 32C34 28 39 24 46 23Q52 16 58 23L62 25L55 28C50 40 39 43 26 42L7 56L14 41L2 46L17 35Z"
  ) + p("M5 4Q29 7 43 21Q36 23 31 28Q21 20 12 18Z", b),
  set("flare", { tilt: 0.115 }),
  1.02,
  11
);
// 21. A tall P with the keyhole in the stem.
add(
  "Keyhole",
  "The gap in the padlock doubles as the stem of a p. It points to local HTTPS and certificate trust.",
  "pool",
  p("M13 25V21A19 19 0 0 1 51 21V25H42V21A10 10 0 0 0 22 21V25Z", a) +
    p("M6 29H58V42Q58 60 40 60H6ZM25 54H32V51H36A8 8 0 0 0 36 35H25Z") +
    dot(35, 43, 3.8),
  set("geo", { track: 4.55 }),
  1,
  8
);
// 22. Route moves from small fragments to a stable, solid shape.
const pixels =
  p("M2 4H12V14H2Z M16 4H26V14H16Z M2 18H12V28H2Z M2 46H12V56H2Z", a) +
  p("M30 4H50V14H60V36H50V46H30V60H18V18H30V34H48V16H30Z");
add(
  "Raster",
  "Loose pixels resolve into a p. The coarse grid echoes the numerals on the proxy’s status pages.",
  "azure",
  pixels,
  set("pixel"),
  1.02,
  10
);
// 23. Six flared strokes from the wildcard syntax.
const wild = rot(13, sym(p("M24 2H40L36 24H28Z", a), 6));
add(
  "Wildcard",
  "A custom six-point asterisk stands for *.localhost. A single rule can match a family of app names.",
  "flare",
  wild,
  set("geo", { track: 4.25 }),
  1.015,
  10
);
// 24. Diagonal transit passes through the hollow of the planet.
const planet = rot(
  -32,
  p("M9 25A24 24 0 0 1 55 25Q32 28 9 25ZM9 39Q32 42 55 39A24 24 0 0 1 9 39Z") +
    r(1, 30, 46, 5.5, 2.75, a) +
    dot(56, 32.75, 5.5, a)
);
add(
  "Orbit",
  "A bright request travels along a local orbit. Even the far end of the line stays close to home.",
  "plum",
  planet,
  set("soft", { track: 5 }),
  1.06,
  9
);
// 25. A P-shaped pennant, with an open, wind-cut terminal.
add(
  "Port of call",
  "The flag of a home port doubles as a p. Its two folds can stand for two services sharing a name.",
  "azure",
  p("M7 9L17 5V57L7 62Z") +
    p("M22 5C33 0 40 16 58 7L51 22L58 35C42 45 34 29 22 35Z", a) +
    p("M22 40Q29 37 36 41L22 50Z", b),
  set("flare", { tilt: 0.07 }),
  1.03,
  8
);
// Five lettering-first studies. A crop is redrawn to read at favicon scale.
function custom(name, idea, colors, mark, word, box) {
  add(name, idea, colors, mark, { lock: word.svg, box: box || [-3, -6, n(word.w + 6), 72] });
}
// 26. The two counters form a trajectory starting inside o and exiting the p.
const pinS = p("M0 60V30A19 19 0 1 1 19 49H14V40H19A10 10 0 1 0 9 30V56Z");
const pinpoint = p(circle(19, 30, 19) + circle(19, 30, 10.4)) + dot(19, 30, 5, a);
custom(
  "Pinpoint",
  "The o holds a dot, like the address inside a browser tab. The p has a deliberately open return stroke.",
  "azure",
  at(9, -11, pinS + dot(19, 30, 5, a), 1.22),
  set("geo", { ch: { 0: [38, pinS], 1: [38, pinpoint] }, track: 3.8 })
);
// 27. Slanted underline runs all the way from the descender of p to the endpoint.
const rush = set("sans", {
  tilt: 0.22,
  track: 4.1,
  extra: (x, w) =>
    p("M0 54H24L" + (w - 18) + " 50L" + (w - 22) + " 60H0Z", a) + dot(w - 9, 55, 5, a),
});
custom(
  "Fast lane",
  "The descender turns into a route beneath the name. One dot marks the end of the journey.",
  "red",
  g(
    "matrix(1.20 0 -.24 1.20 17 -10.8)",
    sans.p[1] + p("M0 55H13L26 52L24 60H0Z", a) + dot(33, 56, 4.4, a)
  ),
  rush,
  [-6, -6, n(rush.w + 8), 72]
);
// 28. Pair of verticals share a slot like a port. One is pushed open on the diagonal.
const joint =
  p("M0 12H6V3H16V12H24V21H16V35Q16 39 20 39H23L20 48H15Q6 48 6 38V21H0Z") +
  p("M28 0H39V19L28 27Z M28 33L39 25V48H28Z", a);
const crop = at(7, 2, joint, 1.24);
custom(
  "Cutover",
  "A diagonal cut splits the l just where “port” meets “less”. The cut echoes a URL slash.",
  "flare",
  crop,
  set("block", { ch: { 3: [23, joint], 4: [16, ""] }, space: { 2: 2, 3: 0, 4: 6 } })
);
// 29. Bring the two original sans curves together along their common tangents.
const standard = set("sans");
const [pairWidth, pairS] = crossover("O", sans.s, standard.pos[7] - standard.pos[6] - sans.s[0]);
custom(
  "Crossover",
  "A diagonal connects the lower curve of the first s to the upper curve of the second, like a request crossing the proxy.",
  "pool",
  at(2.5, 32 - (30 * 59) / pairWidth, pairS, 59 / pairWidth),
  set("sans", { ch: { 6: [pairWidth, pairS], 7: [0, ""] }, space: { 5: 3.6, 6: 0 } })
);
// 30. A route runs across the t, bends over the l and exits into a domain dot.
const joiner =
  line("M9 5V34Q9 44 19 44M33 7V44", 7.9) +
  line("M2 17H16Q23 17 26 12L27 10Q30 5 37 5H43", 7.2, a) +
  dot(45, 5, 5.1, a);
const favicon = at(4, 4, joiner, 1.1);
custom(
  "Detour",
  "The crossbar curves up over the l and ends at a domain dot. It puts a tiny routing diagram in the name.",
  "royal",
  favicon,
  set("soft", { ch: { 3: [37, joiner], 4: [0, ""] }, space: { 2: 4.7, 3: 0, 4: 5 } })
);

// Render individual transparencies with no font, style sheet, embedded image or URL dependency.
function svgOf(c, dark = false, solo = false, inline = false) {
  const v = palettes[c.colors];
  const color = (s) =>
    s
      .replaceAll(ink, "#" + v[+dark])
      .replaceAll(a, "#" + v[+dark + 2])
      .replaceAll(b, "#" + v[+dark + 4]);
  const shape = solo ? c.mark : c.lock;
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' +
    (solo ? "0 0 64 64" : c.box.join(" ")) +
    '" ' +
    (inline ? 'aria-hidden="true"' : 'role="img" aria-label="portless"') +
    ">" +
    (inline ? "" : "<title>portless · " + c.name + "</title>") +
    color(shape) +
    "</svg>"
  );
}
const index = readFileSync(join(here, "source", "gallery.tpl"), "utf8").replace(
  "ARTWORK_DATA",
  () =>
    JSON.stringify(
      collection.map(({ colors, ...d }) => ({ ...d, inks: palettes[colors].map((c) => "#" + c) }))
    )
);
writeFileSync(join(here, "index.html"), index);
for (const c of collection) {
  const dir = join(out, c.slug);
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 4; i++) {
    const filename =
      "portless-" +
      c.slug +
      "-" +
      (i < 2 ? "logo" : "icon") +
      "-" +
      (i % 2 ? "dark" : "light") +
      ".svg";
    writeFileSync(join(dir, filename), svgOf(c, i % 2, i > 1) + "\n");
  }
}
