import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createGzip } from "node:zlib";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

// The file under root that urlPath names, or null. Rejects anything that would
// leave root (.., encoded slashes, NUL) instead of normalising it away.
export function resolveInside(root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  if (decoded.split("/").some((segment) => segment === "..")) return null;
  const file = path.resolve(root, `.${path.posix.normalize(`/${decoded}`)}`);
  const relative = path.relative(root, file);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return file;
}

export function contentType(file) {
  return TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
}

// Reads in small pieces, so a big original never holds up other requests.
const read = promisify(fs.read);
async function hashContent(fd) {
  const hash = createHash("sha1");
  const chunk = Buffer.allocUnsafe(64 * 1024);
  let position = 0;
  for (;;) {
    const { bytesRead } = await read(fd, chunk, 0, chunk.length, position);
    if (!bytesRead) return hash.digest("base64url");
    hash.update(chunk.subarray(0, bytesRead));
    position += bytesRead;
  }
}

// The hash of each file sent so far, until its size or mtime changes. A build
// writes every file again and most come out the same, so the mtime only says
// when to look again: the content decides what a browser has to download.
const hashes = new Map(); // file -> { stamp, hash (a promise) }
function contentHash(fd, file, { size, mtimeMs }) {
  const stamp = `${size} ${mtimeMs}`;
  const known = hashes.get(file);
  if (known?.stamp === stamp) return known.hash;
  const hash = hashContent(fd);
  hashes.set(file, { stamp, hash });
  hash.catch(() => hashes.delete(file));
  return hash;
}

const COMPRESSIBLE = /^(text\/|application\/json|image\/svg)/;

// Sends the file, or only a 304 when the browser says it has this content.
// It is opened in the same tick as the caller's checks and read through that
// one handle, so a build that swaps the folder meanwhile can't mix two builds.
export async function sendFile(res, file, { cache = "no-cache" } = {}) {
  const { req } = res;
  const fd = fs.openSync(file, "r");
  let body = null;
  try {
    const type = contentType(file);
    const compressible = COMPRESSIBLE.test(type);
    const gzip = compressible && /\bgzip\b/.test(req.headers["accept-encoding"] || "");
    const stat = fs.fstatSync(fd);
    const etag = `"${await contentHash(fd, file, stat)}${gzip ? "-gzip" : ""}"`;
    if (res.destroyed) return; // the browser left while the file was hashed
    const headers = { "Cache-Control": cache, ETag: etag, ...(compressible && { Vary: "Accept-Encoding" }) };
    const known = (req.headers["if-none-match"] || "").split(",").map((tag) => tag.trim().replace(/^W\//, ""));
    if (known.includes(etag)) {
      res.writeHead(304, headers).end();
      return;
    }
    res.writeHead(200, {
      ...headers,
      "Content-Type": type,
      ...(gzip ? { "Content-Encoding": "gzip" } : { "Content-Length": stat.size }),
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    body = fs.createReadStream(file, { fd });
    await pipeline(body, ...(gzip ? [createGzip()] : []), res);
  } catch (error) {
    // The browser left half-way (a closed tab): nothing went wrong.
    if (error.code !== "ERR_STREAM_PREMATURE_CLOSE") throw error;
  } finally {
    // The stream closes the file itself, also when the browser leaves.
    if (!body) fs.closeSync(fd);
  }
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// How long a browser may keep a built file. assets/ is as on the site
// (scripts/push-s3.sh): the names carry a hash, so new content has a new name.
// Any other file may be replaced by the next build, so the browser asks each
// time (but Firefox not on Back: a picture replaced under the same name shows
// its old version there until a reload). The page itself is never kept: Back,
// or a tab that a phone restores, would show the old build without asking.
function cacheFor(root, file) {
  if (path.relative(root, file).startsWith(`assets${path.sep}`)) return "private, max-age=31536000, immutable";
  return path.extname(file) === ".html" ? "no-store" : "no-cache";
}

// Serves root like the site's CloudFront: unknown paths get index.html.
export function serveStatic(root, req, res, { spa = false } = {}) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  const urlPath = new URL(req.url, "http://localhost").pathname;
  let file = resolveInside(root, urlPath);
  if (file && !isFile(file) && isFile(path.join(file, "index.html"))) file = path.join(file, "index.html");
  if (!file || !isFile(file)) {
    const index = path.join(root, "index.html");
    if (spa && file && isFile(index)) return sendFile(res, index, { cache: cacheFor(root, index) });
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
    return;
  }
  return sendFile(res, file, { cache: cacheFor(root, file) });
}
