// Adds `cells` to each part of a scene.json: the rectangles of the picture
// (x, y, w, h after each other, in scene pixels) where the part can show at
// some point of its motion. The site draws only those, not the part's whole
// box, which is mostly empty (one speck layer covers the picture with 660
// pixels in all). They never overlap, so each pixel is still drawn once per
// part and looks the same. pack.mjs runs this; on its own, for a scene that's
// already packed:
// Usage: node cells.mjs <webOut>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

// Smaller cells skip a little more, but make scene.json bigger.
const CELL = 32;

// The farthest a part moves, as a share of its amp: sideways, up and down
// (the sums of sines in MovingPicture's shader at their largest).
const REACH = { sway: [1.35, 0, 1.35 * 0.12], hang: [1.25, 0, 0], bow: [1.25, 0, 0], float: [1, 1, 1] };

export async function addCells(dir) {
  const file = path.join(dir, "scene.json");
  const scene = JSON.parse(fs.readFileSync(file, "utf8"));
  const sheets = [];
  for (const { file: sheet } of scene.atlases) {
    sheets.push(await sharp(path.join(dir, sheet)).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true }));
  }
  for (const part of scene.parts) part.cells = cellsOf(part, sheets[part.sheet], scene).flatMap(({ x, y, w, h }) => [x, y, w, h]);
  fs.writeFileSync(file, JSON.stringify(scene));
}

function cellsOf(part, { data, info }, scene) {
  // How many of the part's pixels above and left of (x, y) aren't empty, so
  // that any rectangle can be checked with four look-ups.
  const row = part.w + 1;
  const sums = new Uint32Array(row * (part.h + 1));
  for (let y = 0; y < part.h; y++) {
    for (let x = 0, inRow = 0; x < part.w; x++) {
      if (data[(part.sy + y) * info.width + part.sx + x]) inRow++;
      sums[(y + 1) * row + x + 1] = sums[y * row + x + 1] + inRow;
    }
  }
  const [side, up, down] = part.type === "mover" ? REACH[part.kind].map((share) => share * part.amp) : [0, 0, 0];
  // Whether anything of the part can show between x0 and x1, y0 and y1. (The
  // GPU blends the two pixels around a point: hence the halves and the + 2.)
  const shows = (x0, y0, x1, y1) => {
    const left = Math.max(0, Math.floor(x0 - part.x - side - 0.5));
    const top = Math.max(0, Math.floor(y0 - part.y - down - 0.5));
    const right = Math.min(part.w, Math.floor(x1 - part.x + side - 0.5) + 2);
    const bottom = Math.min(part.h, Math.floor(y1 - part.y + up - 0.5) + 2);
    if (left >= right || top >= bottom) return false;
    return sums[bottom * row + right] - sums[top * row + right] - sums[bottom * row + left] + sums[top * row + left] > 0;
  };
  // Cuts the empty rows and columns off a rectangle's sides.
  const trim = ({ x, y, w, h }) => {
    let right = x + w, bottom = y + h;
    while (!shows(x, y, x + 1, bottom)) x++;
    while (!shows(right - 1, y, right, bottom)) right--;
    while (!shows(x, y, right, y + 1)) y++;
    while (!shows(x, bottom - 1, right, bottom)) bottom--;
    return { x, y, w: right - x, h: bottom - y };
  };

  const margin = Math.ceil(Math.max(side, up, down)) + 2;
  const x0 = Math.max(0, part.x - margin), y0 = Math.max(0, part.y - margin);
  const x1 = Math.min(scene.width, part.x + part.w + margin), y1 = Math.min(scene.height, part.y + part.h + margin);
  if (!shows(x0, y0, x1, y1)) return [];
  const box = trim({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  // The cells that show something, joined with their neighbours: along a
  // row, then with the same stretch of the row above.
  const cells = [];
  for (let y = box.y; y < box.y + box.h; y += CELL) {
    const h = Math.min(CELL, box.y + box.h - y);
    const stretches = [];
    for (let x = box.x, last = null; x < box.x + box.w; x += CELL) {
      const w = Math.min(CELL, box.x + box.w - x);
      if (!shows(x, y, x + w, y + h)) last = null;
      else if (last) last.w += w;
      else stretches.push((last = { x, y, w, h }));
    }
    for (const stretch of stretches) {
      const above = cells.find((c) => c.x === stretch.x && c.w === stretch.w && c.y + c.h === y);
      if (above) above.h += h;
      else cells.push(stretch);
    }
  }
  return cells.map(trim);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await addCells(process.argv[2]);
