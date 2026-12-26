import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { serveStatic } from "../lib/static.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isuzu-static-"));
const root = path.join(dir, "preview");
const errors = [];
let server;
let builds = 0;

before(async () => {
  server = http.createServer((req, res) => {
    Promise.resolve(serveStatic(root, req, res, { spa: true })).catch((error) => {
      errors.push(error);
      res.destroy();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
});

after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const SITE = {
  "index.html": "<!doctype html><script src=/assets/index-aaaaaaaa.js></script>",
  "manifest.json": "{}",
  "assets/index-aaaaaaaa.js": `console.log("${"isuzu ".repeat(1000)}")`,
  "gallery/small/one.webp": Buffer.alloc(200000, "1"),
  "gallery/small/two.webp": Buffer.alloc(200000, "2"),
};

// Writes a build aside and swaps it in, as buildPreview in server.js does:
// every file is new, whatever is in it.
function build(files) {
  const next = `${root}.next`;
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(next, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    fs.utimesSync(file, 1700000000 + builds, 1700000000 + builds);
  }
  builds++;
  if (fs.existsSync(root)) fs.renameSync(root, `${root}.old`);
  fs.renameSync(next, root);
  fs.rmSync(`${root}.old`, { recursive: true, force: true });
}

beforeEach(() => {
  errors.length = 0;
  build(SITE);
});

// node:http, not fetch: fetch hides the encoding and keeps its own idea of a 304.
function request(url, { headers, method = "GET" } = {}) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    http.request({ port, host: "127.0.0.1", path: url, method, headers }, async (res) => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
      } catch (error) {
        reject(error);
      }
    }).on("error", reject).end();
  });
}
const again = (url, first, headers) => request(url, { headers: { ...headers, "If-None-Match": first.headers.etag } });

test("a file the browser already has is not sent again", async () => {
  const first = await request("/gallery/small/one.webp");
  assert.equal(first.status, 200);
  assert.equal(first.headers["cache-control"], "no-cache");
  assert.equal(first.headers["content-type"], "image/webp");
  assert.match(first.headers.etag, /^"[\w-]+"$/);
  assert.deepEqual(first.body, SITE["gallery/small/one.webp"]);

  const second = await again("/gallery/small/one.webp", first);
  assert.equal(second.status, 304);
  assert.equal(second.body.length, 0);
  assert.equal(second.headers.etag, first.headers.etag);
  assert.equal(second.headers["cache-control"], "no-cache");
  for (const known of [`W/${first.headers.etag}`, `"other", ${first.headers.etag}`]) {
    assert.equal((await request("/gallery/small/one.webp", { headers: { "If-None-Match": known } })).status, 304, known);
  }
  assert.equal((await request("/gallery/small/one.webp", { headers: { "If-None-Match": '"other"' } })).status, 200);
});

test("after a rebuild, only what really changed is sent again", async () => {
  const file = path.join(root, "gallery/small/two.webp");
  const { mtime } = fs.statSync(file);
  const one = await request("/gallery/small/one.webp");
  const two = await request("/gallery/small/two.webp");
  const changed = Buffer.alloc(200000, "3"); // the same size: only the content tells
  build({ ...SITE, "gallery/small/two.webp": changed });
  fs.utimesSync(file, mtime, mtime); // Replacement has the same size and timestamp.
  assert.equal((await again("/gallery/small/one.webp", one)).status, 304);
  const fresh = await again("/gallery/small/two.webp", two);
  assert.equal(fresh.status, 200);
  assert.notEqual(fresh.headers.etag, two.headers.etag);
  assert.deepEqual(fresh.body, changed);
});

test("hashed assets are kept, the page never is, and a missing asset can't take the asset's place", async () => {
  const asset = await request("/assets/index-aaaaaaaa.js");
  assert.match(asset.headers["cache-control"], /immutable/);
  for (const url of ["/", "/index.html", "/work", "/assets/index-gone0000.js"]) {
    const page = await request(url);
    assert.equal(page.status, 200, url);
    assert.equal(page.headers["cache-control"], "no-store", url);
    assert.equal(page.body.toString(), SITE["index.html"], url);
  }
  assert.equal((await request("/..%2fsecret")).status, 404);
  assert.equal((await request("/", { method: "POST" })).status, 405);
});

test("text is compressed for browsers that take gzip, under its own ETag", async () => {
  const url = "/assets/index-aaaaaaaa.js";
  const gzip = { "Accept-Encoding": "gzip, deflate, br" };
  const plain = await request(url);
  const packed = await request(url, { headers: gzip });
  assert.equal(plain.headers["content-encoding"], undefined);
  assert.equal(plain.body.toString(), SITE["assets/index-aaaaaaaa.js"]);
  assert.equal(packed.headers["content-encoding"], "gzip");
  assert.ok(packed.body.length < plain.body.length / 10);
  assert.equal(gunzipSync(packed.body).toString(), plain.body.toString());
  assert.notEqual(packed.headers.etag, plain.headers.etag);
  for (const { headers } of [plain, packed]) assert.equal(headers.vary, "Accept-Encoding");
  assert.equal((await again(url, packed, gzip)).status, 304);
  assert.equal((await again(url, packed)).status, 200);
  assert.equal((await request("/gallery/small/one.webp", { headers: gzip })).headers["content-encoding"], undefined);
});

test("HEAD gets the headers alone", async () => {
  const head = await request("/gallery/small/one.webp", { method: "HEAD" });
  const get = await request("/gallery/small/one.webp");
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  for (const name of ["etag", "content-length", "content-type", "cache-control"]) assert.equal(head.headers[name], get.headers[name], name);
});

// Starts a download and stops reading after the first piece.
function startDownload(url) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const req = http.get({ port, host: "127.0.0.1", path: url, agent: false }, (res) => {
      res.once("data", (chunk) => {
        res.pause();
        resolve({ req, res, first: chunk });
      });
    }).on("error", reject);
  });
}

const BIG = 12 * 1024 * 1024; // more than the socket's buffers hold

test("a download that a rebuild overtakes still gets the file it began with", async () => {
  build({ ...SITE, "gallery/big.png": Buffer.alloc(BIG, "a") });
  const { res, first } = await startDownload("/gallery/big.png");
  build({ ...SITE, "gallery/big.png": Buffer.alloc(BIG, "b") });
  let size = first.length;
  for await (const chunk of res) {
    size += chunk.length;
    assert.equal(chunk.at(-1), "a".charCodeAt(0));
  }
  assert.equal(size, BIG);
  assert.equal((await request("/gallery/big.png")).body.at(-1), "b".charCodeAt(0));
  assert.deepEqual(errors, []);
});

const FDS = "/proc/self/fd";
const openFiles = () => fs.readdirSync(FDS).filter((fd) => {
  try {
    return fs.readlinkSync(path.join(FDS, fd)).startsWith(dir);
  } catch {
    return false; // closed meanwhile (the listing itself)
  }
}).length;

test("no file stays open, also when the browser leaves half-way", { skip: !fs.existsSync(FDS) && "needs /proc" }, async () => {
  build({ ...SITE, "gallery/big.png": Buffer.alloc(BIG, "a") });
  const { port } = server.address();
  // Before anything is sent, while the file is still being hashed.
  await new Promise((resolve) => {
    const req = http.get({ port, host: "127.0.0.1", path: "/gallery/big.png", agent: false });
    req.on("error", resolve);
    server.once("request", () => setImmediate(() => req.destroy()));
  });
  // Half-way.
  for (let i = 0; i < 3; i++) (await startDownload("/gallery/big.png")).req.destroy();
  const page = await request("/gallery/small/one.webp");
  await again("/gallery/small/one.webp", page);
  await request("/gallery/small/one.webp", { method: "HEAD" });
  for (let i = 0; openFiles() && i < 200; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(openFiles(), 0);
  assert.deepEqual(errors, []);
});
