// Portless 29. The wave follows the two source bowls along their common
// tangents. The remaining strokes are sections of the same s, trimmed at a
// constant distance from the wave. The gap is transparent at every scale.
const shift = (curve, dx) => curve.map(([x, y]) => [x + dx, y]);
const reverse = (curve) => curve.slice().reverse();
const coords = (xy) => xy.map((v) => Number(v.toFixed(7))).join(" ");
const move = (p) => "M" + coords(p);
const stroke = (c) => ["", "", "L", "Q", "C"][c.length] + c.slice(1).map(coords).join(" ");

// Only the absolute segment forms used by the seven single-letter masters.
function segments(svg) {
  const d = svg.match(/ d="([^"]+)"/)[1];
  let p, start;
  const curves = [];
  for (const [, op, args] of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    const v = args.trim().split(/\s+/).map(Number);
    if (op === "M") {
      p = start = v;
      continue;
    }
    let curve = [p];
    if (op === "H") curve.push([v[0], p[1]]);
    else if (op === "V") curve.push([p[0], v[0]]);
    else if (op === "Z") {
      if (coords(start) === coords(p)) continue;
      curve.push(start);
    } else if ("LQC".includes(op)) {
      for (let i = 0; i < v.length; i += 2) curve.push(v.slice(i, i + 2));
    } else throw Error("Unexpected s command " + op);
    p = curve.at(-1);
    curves.push(curve);
  }
  return curves;
}

// de Casteljau subdivision leaves the original curve exactly in place.
export function split(c, t) {
  const left = [c[0]],
    right = [c.at(-1)];
  while (c.length > 1) {
    c = c.slice(1).map((next, i) => next.map((v, j) => c[i][j] + t * (v - c[i][j])));
    left.push(c[0]);
    right.unshift(c.at(-1));
  }
  return [left, right];
}

// For y = -mx + b, the tangent point is the extremum of y + mx.
// The two facing extrema have the same b when the line touches both.
function contact(curve, m, side) {
  const height = ([x, y]) => m * x + y;
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 38; i++) {
    const t = (lo + hi) / 2,
      [l] = split(curve, t);
    if (side * (height(l.at(-1)) - height(l.at(-2))) > 0) lo = t;
    else hi = t;
  }
  const [head, tail] = split(curve, (lo + hi) / 2);
  return { head, tail, b: height(tail[0]) };
}

function tangent(bottom, top) {
  let lo = 0,
    hi = 8;
  for (let i = 0; i < 38; i++) {
    const m = (lo + hi) / 2;
    if (contact(bottom, m, 1).b > contact(top, m, -1).b) lo = m;
    else hi = m;
  }
  const m = (lo + hi) / 2;
  const lower = contact(bottom, m, 1),
    upper = contact(top, m, -1);
  if (Math.abs(lower.b - upper.b) > 1e-7) throw Error("No common tangent");
  return [lower.head, upper.tail];
}

// The kept side is to the left of the first edge, to the right of
// the second. Measure perpendicular distance in the final, slanted face.
function trim(curves, [a, b], inset, tilt = 0) {
  const nx = a[1] - b[1],
    ny = b[0] - a[0];
  const limit = inset * Math.hypot(nx, ny + tilt * nx);
  const inside = ([x, y]) => (x - a[0]) * nx + (y - a[1]) * ny <= -limit;
  const kept = [];
  for (const segment of curves) {
    const start = inside(segment[0]),
      end = inside(segment.at(-1));
    if (start === end) {
      if (start) kept.push(segment);
      continue;
    }
    let lo = 0,
      hi = 1;
    for (let i = 0; i < 42; i++) {
      const t = (lo + hi) / 2;
      if (inside(split(segment, t)[0].at(-1)) === start) lo = t;
      else hi = t;
    }
    const [head, tail] = split(segment, (lo + hi) / 2);
    kept.push(start ? head : tail);
  }
  // A cut may cross the terminal as well as the spine. Bridge the missing
  // section with a straight edge that runs parallel to the wave.
  let d = move(kept[0][0]);
  for (let i = 0; i < kept.length; i++) {
    const c = kept[i];
    if (i && coords(c[0]) !== coords(kept[i - 1].at(-1))) d += "L" + coords(c[0]);
    d += stroke(c);
  }
  return d;
}
const between = (curves, from, to) =>
  from < to ? curves.slice(from + 1, to) : [...curves.slice(from + 1), ...curves.slice(0, to)];
// Side bearings and stroke weight vary by face. Measure the gap in
// the same coordinates as the master letterforms.
const cutbacks = { O: 5.8, A: 4.7, B: 4.4, C: 5.5, D: 2.6, E: 5.8, F: 3.6 };

// Segment numbers for the bottom inside, top outside, top inside and
// bottom outside of each master. The contour winds in drawing order.
const bowls = {
  O: [2, 4, 8, 10],
  A: [8, 10, 2, 4],
  B: [2, 4, 8, 10],
  D: [7, 9, 2, 4],
  F: [5, 7, 1, 3],
  E: [5, 8, 18, 20],
};
export function crossover(key, [width, glyph], gap, tilt = 0, inset = cutbacks[key]) {
  // Give the diagonal room to pass the two flat terminals without touching.
  // Keep the kerning of the uncut version.
  const clearance = { O: 2.7, B: 5.8, D: 3.8, E: 2.5 }[key] ?? 0;
  const dx = Number((width + gap + clearance).toFixed(4));
  const l = segments(glyph),
    r = l.map((c) => shift(c, dx));
  let left, right, accent;
  const draw = (d) => glyph.replace(/ d="[^"]+"/, ' d="' + d + '"');
  if (key === "C") {
    // Match the rounded master at both ends. Include both pen radii
    // when trimming the centerlines so the visible gap is the same.
    const [a, b] = tangent(reverse(l[2]), reverse(r[0]));
    const edge = [a.at(-1), b[0]];
    const pen = Number(glyph.match(/stroke-width="([^"]+)"/)[1]);
    left = draw(trim(l.slice(0, 2), edge, inset + pen));
    right = draw(trim(r.slice(1), reverse(edge), inset + pen));
    const d = move(a[0]) + stroke(a) + "L" + coords(b[0]) + stroke(b);
    accent = draw(d).replace("INK", "HUE");
  } else {
    let parts, top, bottom;
    const [i, j, k, h] = bowls[key];
    if (key === "E") {
      top = [l[3].at(-1), r[8].at(-1)];
      bottom = [r[16].at(-1), l[21].at(-1)];
      parts = [...l.slice(0, 4), top, ...r.slice(9, 17), bottom, ...l.slice(22)];
    } else {
      const [a, b] = tangent(l[i], r[j]);
      const [d, c] = tangent(reverse(l[h]), reverse(r[k]));
      top = [a.at(-1), b[0]];
      bottom = [c[0], d.at(-1)];
      parts = [a, top, b, ...between(r, j, k), reverse(c), bottom, reverse(d), ...between(l, h, i)];
    }
    left = draw(trim(between(l, i, h), top, inset, tilt) + "Z");
    right = draw(trim(between(r, k, j), bottom, inset, tilt) + "Z");
    const d = move(parts[0][0]) + parts.map(stroke).join("") + "Z";
    accent = '<path fill="HUE" d="' + d + '"/>';
  }
  return [Number((width + dx).toFixed(4)), left + right + accent];
}
