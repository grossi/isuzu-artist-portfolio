import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const SIZE = 480;
const inFlight = new Map();

// The disk cache, browser URL and retained tile all need to notice when
// another upload takes the same name. A missing cover must still be editable.
export function thumbnailKey(source) {
  const stat = fs.statSync(source, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  return createHash("sha1").update(`${source}\0${stat.ino}\0${stat.size}\0${stat.ctimeNs}\0${stat.mtimeNs}`).digest("hex");
}

export async function thumbnail(source, cacheDir) {
  const key = thumbnailKey(source);
  if (!key) throw new Error("Missing thumbnail source");
  const file = path.join(cacheDir, `${key}.webp`);
  if (fs.existsSync(file)) return file;
  if (!inFlight.has(key)) {
    fs.mkdirSync(cacheDir, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    const job = sharp(source)
      .resize({ width: SIZE, height: SIZE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 75 })
      .toFile(temp)
      .then(() => fs.renameSync(temp, file))
      .finally(() => inFlight.delete(key));
    inFlight.set(key, job);
  }
  await inFlight.get(key);
  return file;
}
