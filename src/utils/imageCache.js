const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

// Encoded webps, kept between runs so that only new or changed pictures are
// encoded again. Git ignores the folder, `yarn install` and the admin's
// Discard leave it alone, and deleting it is always safe.
//
// An entry is named after everything that decides the result: the source's
// bytes, the settings, and the versions of sharp and its libraries. It holds
// the webp's hash, then the webp, so that a damaged one is noticed.
// If encode() below does something new with the same settings, rename the
// folder, or the old webps are kept.
const CACHE_DIR = path.join(__dirname, "../../node_modules/.cache/isuzu-images");
const HASH_LENGTH = 64;

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const filesIn = (dir) => fs.readdirSync(dir).map((name) => path.resolve(dir, name));

// The cache only saves time: a missing or read-only one must not fail a build.
function ifPossible(action) {
  try {
    return action();
  } catch {
    return undefined;
  }
}

function readEntry(entry) {
  const content = ifPossible(() => fs.readFileSync(entry));
  const data = content?.subarray(HASH_LENGTH);
  return data && sha256(data) === content.toString("latin1", 0, HASH_LENGTH) ? data : undefined;
}

// Prepared in the cache folder and moved into place, so that a run that is
// killed, or a second one at the same time, never leaves half a file.
function write(file, data) {
  const temp = path.join(CACHE_DIR, `${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, file);
  } catch {
    // No usable cache folder, or it is on another disk.
    ifPossible(() => fs.rmSync(temp, { force: true }));
    fs.writeFileSync(file, data);
  }
}

// jobs: { source, destination, crop, resize, webp }, the last three as sharp
// takes them. dirs: the folders the jobs write to. Anything else in them is
// deleted, so files left over from renamed or deleted sources don't keep
// shipping (the folders are gitignored).
async function writeImages(jobs, dirs) {
  const wanted = new Set(jobs.map(({ destination }) => path.resolve(destination)));
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
    for (const file of filesIn(dir)) if (!wanted.has(file)) fs.rmSync(file, { recursive: true, force: true });
  }

  ifPossible(() => fs.mkdirSync(CACHE_DIR, { recursive: true }));
  const unused = new Set(ifPossible(() => filesIn(CACHE_DIR)));
  const encoding = new Map(); // entry → the encode in progress
  let encoded = 0;

  const encode = async (entry, sourceHash, source, { crop, resize, webp }) => {
    const image = crop ? sharp(source).extract(crop) : sharp(source);
    const data = await image.resize(resize).webp(webp).toBuffer();
    encoded++;
    ifPossible(() => {
      // A picture replaced meanwhile must not be kept under the old one's name.
      if (sha256(fs.readFileSync(source)) === sourceHash) write(entry, Buffer.concat([Buffer.from(sha256(data)), data]));
    });
    encoding.delete(entry);
    return data;
  };

  await Promise.all(jobs.map(async ({ source, destination, ...settings }) => {
    const sourceHash = sha256(fs.readFileSync(source));
    const entry = path.join(CACHE_DIR, sha256(JSON.stringify([sourceHash, settings, sharp.versions])));
    unused.delete(entry);
    let data = readEntry(entry);
    if (!data) {
      // Some pictures are in the gallery and on a work page: encoded once.
      if (!encoding.has(entry)) encoding.set(entry, encode(entry, sourceHash, source, settings));
      data = await encoding.get(entry);
    }
    if (!ifPossible(() => fs.readFileSync(destination).equals(data))) write(destination, data);
  }));

  // Only entries that were there before: another run may be adding its own.
  for (const entry of unused) ifPossible(() => fs.rmSync(entry, { recursive: true, force: true }));
  console.log(`Images: ${encoded} encoded, ${jobs.length - encoded} reused`);
}

module.exports = { writeImages };
