import { crossover, split } from "./crossover.mjs";
// Outlined letterforms drawn for portless. Coordinates share baseline 48 and nominal x-height 36.
const ink = "INK",
  a = "HUE";
const n = (v) => Math.round(v * 1000) / 1000;
const path = (d, c = ink) => '<path fill="' + c + '" fill-rule="evenodd" d="' + d + '"/>';
const disc = (x, y, r, c = a) =>
  '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + c + '"/>';
const line = (d, w = 6.6, c = ink) =>
  '<path d="' +
  d +
  '" stroke="' +
  c +
  '" stroke-width="' +
  w +
  '" stroke-linecap="round" stroke-linejoin="round" fill="none"/>';
const curve = (x, y, r) =>
  "M" +
  (x - r) +
  " " +
  y +
  "a" +
  r +
  " " +
  r +
  " 0 1 1 " +
  r * 2 +
  " 0a" +
  r +
  " " +
  r +
  " 0 1 1 " +
  -2 * r +
  " 0Z";
const group = (tr, s) => '<g transform="' + tr + '">' + s + "</g>";
const at = (x, y, s, k = 1, l = k) =>
  group(
    "translate(" +
      n(x) +
      " " +
      n(y) +
      ")" +
      (k !== 1 || l !== 1 ? " scale(" + n(k) + " " + n(l) + ")" : ""),
    s
  );
const slant = (s, angle) =>
  angle ? group("matrix(1 0 " + -angle + " 1 " + n(angle * 48) + " 0)", s) : s;
const strokes = (d) => path(d, a);
const font = {};
// A. An open, unbracketed humanist sans. The exits are cut in the direction of reading.
font.A = {
  title: "Humanist",
  info: "Open counters and angled terminals",
  pair: [4.4, 6, 1.9, 6.1, 5.3, 4.2, 3.8],
  p: [
    35,
    path(
      "M0 12H7L7.8 17.4Q12 11 20 11C29.4 11 35 18.5 35 29.7C35 41.3 28.5 49 18.5 49Q12.4 49 8 44V59L0 61ZM8 27.1V33C8 38 11.6 42.3 17.6 42.3C23.8 42.3 26.9 37 26.9 30S23.5 17.7 17.8 17.7Q10.4 17.7 8 27.1Z"
    ),
  ],
  o: [
    35,
    path(
      "M17.5 11C28.2 11 35 18.7 35 29.8C35 41.1 27.7 49 17.5 49S0 41.6 0 30C0 18.6 7.1 11 17.5 11M17.5 17.5C11.3 17.5 8.2 22.6 8.2 30S11.4 42.5 17.5 42.5C23.6 42.5 26.8 37.4 26.8 30S23.7 17.5 17.5 17.5Z"
    ),
  ],
  r: [21, path("M0 12H7L7.8 19Q11.1 10.1 21.3 11.3L20.3 19.2C13 18 8 23.3 8 31V48H0Z")],
  t: [
    22.3,
    path(
      "M0 12H5.4V4L13.4 1.8V12H22V18.6H13.4V36Q13.4 44 22 41L22.6 47.4Q19.4 49 15.4 49Q5.4 49 5.4 37V18.6H0Z"
    ),
  ],
  l: [8, path("M0 1.3L8 -1V48H0Z")],
  e: [
    33,
    path(
      "M32.8 32H8C8.7 43.7 20 44.8 28.7 39L32 44.4Q26 49 17.7 49C6.6 49 0 41.5 0 30.3C0 19.3 6.9 11 17.2 11Q34 11 32.8 32M8.2 26.4H25.3C25.2 20.6 22 17.3 17.2 17.3Q9.7 17.3 8.2 26.4Z"
    ),
  ],
  s: [
    28,
    path(
      "M27.2 15L23.9 20.9C20.7 18.5 17.5 17.4 14 17.4C10 17.4 8.2 19.1 8.2 21.4C8.2 28 28 24.9 28 37.7C28 44.7 22.3 49 13.6 49Q5.4 49 0 44L3.4 38.3Q8.3 42.7 14 42.7C17.9 42.7 20.4 41.1 20.4 38.3C20.4 31.7 .6 34.8 .6 22C.6 15.7 6.3 11 14.3 11Q21.7 11 27.2 15Z"
    ),
  ],
  open: [
    35,
    path(
      "M0 61V30C0 18.6 7.1 11 17.5 11C28.2 11 35 18.7 35 29.8C35 41.1 27.7 49 17.5 49H12V42.5H17.5C23.6 42.5 26.8 37.4 26.8 30S23.7 17.5 17.5 17.5C11.3 17.5 8 22.6 8 30V59Z"
    ),
  ],
  point: disc(17.5, 30, 4.7),
  cut: [8.7, strokes("M0 1.3L8.7 -1V17L0 24ZM0 30.7L8.7 23.7V48H0Z")],
};
// B. Tall-sided display letters. A compact, almost poster-like cut.
font.B = {
  title: "Condensed",
  info: "Dense ink and tall, narrow bowls",
  pair: [2.8, 3.4, 1.7, 3.6, 3, 2.4, 2.4],
  p: [
    28,
    path(
      "M0 12H10.4V16.2Q13 11.4 19 11.4Q28 11.4 28 23V37Q28 48.6 19 48.6Q13.6 48.6 10.8 44.3V60H0ZM10.8 24V36Q10.8 41 14 41Q17.2 41 17.2 36V24Q17.2 19 14 19Q10.8 19 10.8 24Z"
    ),
  ],
  o: [
    28,
    path(
      "M14 11Q28 11 28 25V35Q28 49 14 49Q0 49 0 35V25Q0 11 14 11M14 18.5Q10.6 18.5 10.6 23.5V36.5Q10.6 41.5 14 41.5Q17.4 41.5 17.4 36.5V23.5Q17.4 18.5 14 18.5Z"
    ),
  ],
  r: [19, path("M0 12H10V19Q12 11 19 11V23Q10.8 23 10.8 32V48H0Z")],
  t: [19, path("M0 12H3.5V3H14V12H19V20H14V37Q14 40 17 40H19V48H12Q3.5 48 3.5 40V20H0Z")],
  l: [10.8, path("M0 0H10.8V48H0Z")],
  e: [
    27.5,
    path(
      "M27.5 32.7H10.4V37Q10.4 42 13.9 42Q17.3 42 17.3 37V35.7H27.5Q27.5 49 14 49Q0 49 0 35V25Q0 11 14 11Q27.5 11 27.5 25ZM10.4 26.4H17.3V23Q17.3 18.1 13.9 18.1Q10.4 18.1 10.4 23Z"
    ),
  ],
  s: [
    26,
    path(
      "M0 36H10Q10 42.1 13.2 42.1Q16 42.1 16 39C16 33.2 .4 34 .4 22Q.4 11 13.3 11Q25.6 11 25.6 22.7H16Q16 17.9 13 17.9Q10.2 17.9 10.2 20.7C10.2 26 26 25.5 26 37.3Q26 49 13 49Q0 49 0 36Z"
    ),
  ],
  open: [
    31,
    path(
      "M0 60V26Q0 11 15.5 11Q31 11 31 26V34Q31 49 16 49H13.7V41H15.6Q21 41 21 35V25Q21 19 15.5 19Q10 19 10 25V60Z"
    ),
  ],
  wideO: [
    31,
    path(
      "M15.5 11Q31 11 31 25V35Q31 49 15.5 49Q0 49 0 35V25Q0 11 15.5 11M15.5 19Q10 19 10 25V35Q10 41 15.5 41Q21 41 21 35V25Q21 19 15.5 19Z"
    ),
  ],
  point: disc(15.5, 30, 3.55),
  cut: [11, strokes("M0 0H11V17L0 26ZM0 33L11 24V48H0Z")],
};
// C. The same pen width follows every bend, including the crossover.
const roundBowl = "M3.3 30A15.2 15.2 0 1 0 33.7 30A15.2 15.2 0 1 0 3.3 30";
const eEntry = [
  [29.2, 40.1],
  [19.2, 50.2],
  [3.3, 44],
  [3.3, 30],
];
function roundedE(weight, crop = 0) {
  const [, tail] = split(eEntry, crop);
  const pts = tail.map((pair) => pair.map((value) => Number(value.toFixed(7))).join(" "));
  return line(
    "M" + pts[0] + "C" + pts.slice(1).join(" ") + "C3.3 10.2 31.7 9 31.7 29.3H4.4",
    weight
  );
}
font.C = {
  title: "Rounded",
  info: "Soft terminals and one continuous pen width",
  pair: [5.6, 6.6, 4.5, 6.7, 6.2, 5.1, 5.5],
  p: [37, line("M3.3 57V30") + line(roundBowl)],
  o: [37, path(curve(18.5, 30, 18.5) + curve(18.5, 30, 11.9))],
  r: [19.4, line("M3.3 44.7V29Q3.3 15.3 16.1 15.3")],
  t: [22, line("M6.8 6V32Q6.8 44.7 18.7 44.7M3.3 16.4H18.7")],
  l: [11, line("M3.3 3.3V37Q3.3 44.7 8.4 44.7")],
  e: [35, roundedE(6.6)],
  s: [
    27,
    line(
      "M22.8 18.9C18.4 12.3 3.9 13.9 3.9 22.2C3.9 30.5 23.7 28 23.7 37.4C23.7 45.7 10.3 48.3 3.3 41.3"
    ),
  ],
  open: [37, line("M3.3 57V30A15.2 15.2 0 1 1 18.5 45.2H14.3")],
  point: disc(18.5, 30, 5.55),
  cut: [
    12,
    strokes(
      "M0 3.4A3.4 3.4 0 0 1 6.8 3.4V17.2L0 23.8ZM0 31L6.8 24.4V36Q6.8 41.5 9.3 41.5C14 41.5 14 48 9.3 48Q0 48 0 36Z"
    ),
  ],
};

// D. A high-contrast cut with scooped feet. The dropped ear on r clears t.
font.D = {
  title: "Serif",
  info: "Carved feet and high contrast",
  pair: [1.4, 1.3, 1, 0.6, 1.8, 1.7, 2.4],
  p: [
    39,
    path(
      "M.5 13.5L14.2 10.6V16.8Q18 10.5 25 10.5C34 10.5 39.5 18.4 39.5 28.7C39.5 42 32.6 49 21.3 49Q17.1 49 14.2 47.2V52Q14.2 57.7 20 58.2V60H0V58.2Q4.2 58 4.2 53V22Q4.2 16.7 .5 15.3ZM14.2 37Q14.2 45.7 20.7 45.7C26 45.7 28.5 39.6 28.5 28.9C28.5 19.7 26.3 15.7 21.5 15.7Q16.7 15.7 14.2 20.4Z"
    ),
  ],
  o: [
    37,
    path(
      "M18.5 10.5C30.2 10.5 37 18.1 37 29.7S29.9 49 18.5 49C7 49 0 41.4 0 29.9S7.3 10.5 18.5 10.5ZM17.6 13.6C12.8 13.6 10.8 19.2 10.8 28C10.8 40.1 13.5 46 19.4 46C24.1 46 26.2 40.1 26.2 31.7C26.2 19.5 23.3 13.6 17.6 13.6Z"
    ),
  ],
  r: [
    30,
    path(
      "M0 13.6L13.9 10.4V19.6Q17.6 10.5 23.9 10.5Q30 10.5 30 16.3Q30 21.4 25.3 21.4C20 21.4 20.3 16.7 18.6 17Q15 18.3 14.2 25.7V39.6Q14.2 46 20.9 46.3V48H0V46.3Q4.2 45.8 4.2 40.9V22Q4.2 16.2 0 15.3Z"
    ),
  ],
  t: [
    24,
    path(
      "M0 14Q8.4 10.9 12.5 2H14.6V12H23.3V16.1H14.6V36.2Q14.6 46.7 23.1 41.2L24.5 42.6Q20.8 49 13.5 49Q4.7 49 4.7 39V16.1H0Z"
    ),
  ],
  l: [18.5, path("M0 2.8L14 -1V39Q14 45.8 18.5 46.3V48H0V46.3Q4 45.8 4 40V12Q4 5.2 0 4.5Z")],
  e: [
    34,
    path(
      "M34 26.7H10.7C10.7 39.2 22.2 45.8 32.3 35.1L34 36.3Q29.4 49 17.3 49C6.5 49 0 41.2 0 30C0 18.3 7 10.5 18.3 10.5Q33.7 10.5 34 26.7ZM10.7 23.6L23.5 22.9Q23.5 13.7 17.5 13.7Q11.4 13.7 10.7 23.6Z"
    ),
  ],
  s: [
    28.5,
    path(
      "M26.8 12.8L27.4 23H25.3C21.8 11 8 11.6 8 18.5C8 25.4 28.5 24.7 28.5 37.2C28.5 46.7 19.2 52.3 1.1 47L0 35.8H2.2C6 48.5 20.6 48.2 20.6 41.5C20.6 34.1 .7 35.3 .7 22.5C.7 13 10.5 7.5 26.8 12.8Z"
    ),
  ],
  open: [
    37,
    path(
      "M0 60V58.3Q4.2 57.2 4.2 52V30Q4.2 10.5 21.1 10.5C31.3 10.5 37.9 18 37.9 29Q37.9 49 17.5 49V45.2Q28 45.2 28 29C28 19.2 25.6 13.6 21.1 13.6Q13.9 13.6 13.9 29V52Q13.9 57.6 18.5 58.3V60Z"
    ),
  ],
  point: disc(18.5, 30, 4.2),
  cut: [
    18.5,
    strokes(
      "M0 2.8L14 -1V17L4 25V12Q4 5.2 0 4.5ZM4 31L14 23V39Q14 45.8 18.5 46.3V48H0V46.3Q4 45.8 4 40Z"
    ),
  ],
};
// E. Wide modular plates, clipped corners and offset joints.
font.E = {
  title: "Machined",
  info: "Wide proportions and precise bevels",
  pair: [4.1, 4, 3.8, 4, 4, 3.5, 3.5],
  p: [40, path("M0 12H32L40 20V40L32 48H10V60H0ZM10 21V39H26L30 35V25L26 21Z")],
  o: [
    40,
    path(
      "M8 12H32L40 20V40L32 48H8L0 40V20ZM13.6 21L10 24.6V35.4L13.6 39H26.4L30 35.4V24.6L26.4 21Z"
    ),
  ],
  r: [26, path("M0 48V20L8 12H26V21H14L10 25V48Z")],
  t: [23, path("M0 2H10V12H23V21H10V35L14 39H23V48H8L0 40Z")],
  l: [13, path("M0 0H10V36L13 39V48H8L0 40Z")],
  e: [
    39,
    path(
      "M39 33.5H10V37L13 40H26L29 37H39V40L31 48H8L0 40V20L8 12H31L39 20ZM10 26.5H29V23L26 20H13L10 23Z"
    ),
  ],
  s: [
    36,
    path(
      "M0 37H10L12.5 40H24L26 38V35L24.5 33.5H7L.5 27V19L7.5 12H29L35.5 18.5V23H26L23.5 20H12L10 22V25L11.5 26.5H29L36 33.5V41L29 48H7L0 41Z"
    ),
  ],
  open: [40, path("M0 60V20L8 12H32L40 20V40L32 48H15V39H26L30 35V25L26 21H14L10 25V55L5 60Z")],
  point: strokes("M15.5 28L18 25.5H24.5V32L22 34.5H15.5Z"),
  cut: [13, strokes("M0 0H10V16L0 26ZM0 33L10 23V36L13 39V48H8L0 40Z")],
};
// F. Inclined letters with a short exit stroke and a flat brush cut.
font.F = {
  title: "Italic",
  info: "A fast rake with a flat brush finish",
  tilt: 0.245,
  pair: [3, 3.7, 1.7, 4.2, 3.7, 2.4, 2],
  p: [
    37,
    path(
      "M0 13L11 11V16Q15 11 22 11Q37 11 37 29Q37 49 19 49Q14 49 11 45V58L0 61ZM11 29V36Q11 41 16.7 41Q25.8 41 25.8 29Q25.8 19 19.6 19Q11 19 11 29Z"
    ),
  ],
  o: [
    37,
    path(
      "M19 11Q37 11 37 28Q37 49 17.6 49Q0 49 0 31Q0 11 19 11M19.5 19Q11 19 11 32Q11 41 17 41Q26 41 26 28Q26 19 19.5 19Z"
    ),
  ],
  r: [22, path("M0 13L11 11V18Q14 11 23.4 11L22 22Q11 21.5 11 33V48H0Z")],
  t: [22, path("M0 13H4V5L15 2V13H23L22 21H15V36Q15 41 23 39L22 47Q19.5 49 14 49Q4 49 4 38V21H0Z")],
  l: [14, path("M0 2L11 -1V35Q11 39 15 39L14 48Q0 51 0 38Z")],
  e: [
    35,
    path(
      "M34 31L11 34Q13 45 31.3 37L33 44Q27 49 17.7 49Q0 49 0 32Q0 11 20 11Q38 11 34 31M11 27L24.8 25.5Q24.8 18.4 19.3 18.4Q12.7 18.4 11 27Z"
    ),
  ],
  s: [
    30,
    path(
      "M30 13L28 21Q12.3 16 12.3 21.5C12.3 25.9 30 24.4 30 36Q30 54 0 47L1.4 38Q19 44 19 38.2C19 34.7 1.4 34 1.4 23Q1.4 6 30 13Z"
    ),
  ],
  open: [
    37,
    path(
      "M0 61V31Q0 11 19 11Q37 11 37 28Q37 49 15 49V41Q26 41 26 28Q26 19 19.5 19Q11 19 11 32V58Z"
    ),
  ],
  point: disc(18.6, 30, 4.7),
  cut: [14, strokes("M0 2L11 -1V17L0 24ZM0 31L11 24V35Q11 39 15 39L14 48Q0 51 0 38Z")],
};

for (const [key, face] of Object.entries(font)) {
  face.cross = crossover(key, face.s, face.pair[6], face.tilt);
}

// The widths for the three typographic designs are calculated from the new lettering.
// Compact marks are sized to the available square after the oblique transformation.
function compact(shape, w, top, bottom, tilt = 0) {
  const L = Math.min(0, (48 - bottom) * tilt),
    R = w + Math.max(0, (48 - top) * tilt);
  const k = 59 / Math.max(R - L, bottom - top);
  return at(32 - ((L + R) / 2) * k, 32 - ((top + bottom) / 2) * k, slant(shape, tilt), k);
}
function word(id, f) {
  const tilt = f.tilt || 0;
  let shapes = "",
    x = 0;
  const letters = ["p", "o", "r", "t", "l", "e", "s", "s"];
  if (id === "26") {
    letters[0] = "open";
    if (f === font.B) letters[1] = "wideO";
  }
  if (id === "28") letters[4] = "cut";
  if (id === "29") letters.splice(6, 2, "cross");
  for (let i = 0; i < letters.length; i++) {
    const [width, svg] = f[letters[i]];
    shapes += at(x, 0, svg + (id === "26" && i === 1 ? f.point : ""));
    x += width + (i < letters.length - 1 ? f.pair[i] : 0);
  }
  return { svg: slant(shapes, tilt), w: x + tilt * 41 };
}
export function typeset(base, key) {
  const id = base.id,
    f = font[key],
    tilt = f.tilt || 0,
    type = word(id, f);
  let mark = base.mark,
    lock = type.svg,
    width = type.w;
  if (id === "26") {
    const [w, s] = f.open;
    let dx = key === "D" ? 2.5 : 0;
    mark = compact(s + at(dx, 0, f.point), w, 10, 61, tilt);
  } else if (id === "28") {
    mark = compact(
      f.t[1] + at(f.t[0] + f.pair[3], 0, f.cut[1]),
      f.t[0] + f.pair[3] + f.cut[0] + 1,
      -1,
      50,
      tilt
    );
  } else if (id === "29") {
    mark = compact(f.cross[1], f.cross[0], 8, 52, tilt);
  } else {
    const dims = {
      A: [0.94, 10],
      B: [0.89, 6],
      C: [0.91, 9],
      D: [0.96, 9],
      E: [1, 10],
      F: [0.96, 8],
    };
    const [scale, space] = dims[key],
      gap = space + (id === "10" ? -3 : 0);
    const k = scale * (id === "10" ? 1.13 : 1);
    if (id === "01") mark = mark.replaceAll("INK", "TONE");
    lock = at(0, 28 - 32 * k, mark, k) + at(64 * k + gap, 0, lock);
    width += 64 * k + gap;
  }
  return { box: [-5, -6, n(width + 10), 72], lock, mark };
}
export const faces = Object.fromEntries(
  Object.entries(font).map(([k, { title, info }]) => [k, { title, info }])
);

// A percentage here measures the actual width of the round pen. Keep
// the original 29C geometry at zero.
export function rounded29C(percent) {
  if (!Number.isInteger(percent) || percent < 0 || percent > 60)
    throw RangeError("Choose 0 to 60 percent");
  if (percent === 0) return typeset({ id: "29" }, "C");
  const source = font.C;
  const delta = n((6.6 * percent) / 100);
  const pen = n(6.6 + delta);
  const face = { ...source };
  for (const key of "prtls") {
    const [advance, svg] = source[key];
    face[key] = [advance, svg.replaceAll('stroke-width="6.6"', 'stroke-width="' + pen + '"')];
  }
  // The o has the same circular centerline as the bowl of p.
  face.o = [37, line(roundBowl + "Z", pen)];
  // Pull the tip back along the existing cubic to keep the e open.
  face.e = [35, roundedE(pen, delta * 0.025)];
  // Keep the original tracking inside the ss. Recompute the cutbacks
  // with the wider pen to retain 5.5 units of transparent space.
  const tracking = [0.48, 0.42, 0.78, 0.42, 0.42, 0.63, 0];
  face.pair = source.pair.map((gap, i) => gap + tracking[i] * delta);
  face.cross = crossover("C", face.s, face.pair[6]);
  const { w, svg } = word("29", face);
  return {
    lock: svg,
    box: [n(-5 - delta / 2), n(-6 - delta / 2), n(w + 10 + delta), n(72 + delta)],
    mark: compact(at(delta / 2, 0, face.cross[1]), face.cross[0] + delta, 8, 52),
  };
}
