import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./lib/config.js";
import { HttpError, describeError, wrapError } from "./lib/errors.js";
import { Jobs, summary } from "./lib/jobs.js";
import { shared } from "./lib/shared.js";
import { contentType, sendFile, serveStatic } from "./lib/static.js";
import { thumbnail, thumbnailKey } from "./lib/thumbs.js";
import { receiveUploads, removeTemp } from "./lib/uploads.js";
import { CAROUSEL_DIR, DEFAULT_FOCUS_Y, FOCUS_CHOICES, GALLERY_DIR, Workspace, commitMessage, isImageFile } from "./lib/workspace.js";
import { matchLang, translate } from "./public/i18n/translate.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const config = loadConfig();
const workspace = new Workspace(config);
const jobs = new Jobs();
const previewDir = path.join(config.stateDir, "preview");
const thumbDir = path.join(config.stateDir, "thumbs");
const uploadDir = path.join(config.stateDir, "uploads");
fs.mkdirSync(config.stateDir, { recursive: true });

// Housekeeping before anything can take the lock.
await workspace.recover();
fs.rmSync(uploadDir, { recursive: true, force: true });
pruneThumbs();

// Bumped by every draft edit: stale browser tabs get a 409 instead of
// overwriting newer changes, and the preview knows when it is out of date.
// Seeded from the clock so a tab from before a restart never matches.
let version = Date.now();
let preview = fs.existsSync(path.join(previewDir, "index.html"))
  ? { version: 0, builtAt: fs.statSync(path.join(previewDir, "index.html")).mtime.toISOString() }
  : null;

function pruneThumbs() {
  const monthAgo = Date.now() - 30 * 24 * 3600 * 1000;
  for (const name of fs.existsSync(thumbDir) ? fs.readdirSync(thumbDir) : []) {
    const file = path.join(thumbDir, name);
    if (fs.statSync(file).mtimeMs < monthAgo) fs.rmSync(file, { force: true });
  }
}

// The frontend as it was when this server started: a deploy that brings a
// newer admin/ from main must not serve new pages to the old server.
const ASSETS = new Map(
  fs.readdirSync(path.join(here, "public"), { recursive: true })
    .filter((name) => fs.statSync(path.join(here, "public", name)).isFile())
    .map((name) => [`/${name.split(path.sep).join("/")}`, fs.readFileSync(path.join(here, "public", name))])
);
ASSETS.set("/", ASSETS.get("/index.html"));
ASSETS.set("/vendor/Sortable.min.js", fs.readFileSync(path.join(here, "node_modules/sortablejs/Sortable.min.js")));

// The live markdown preview uses the site's own markdown-to-jsx (the
// workspace's node_modules), its "react" import pointed at a stub. Kept from
// the first read, so a yarn install during a job can't break the page.
let markdownSource = null;
function markdownModule() {
  if (!markdownSource) {
    const source = fs.readFileSync(workspace.file("node_modules/markdown-to-jsx/dist/index.modern.js"), "utf-8");
    const patched = source.replace(/from\s*"react"/, 'from"/react-shim.js"');
    if (patched === source) throw new HttpError(500, "markdown-build");
    markdownSource = Buffer.from(patched);
  }
  return markdownSource;
}

// When the admin runs from the workspace, a deploy can update its code, or
// the site's rules it loaded at startup (src/utils/).
const adminPath = path.relative(config.workspace, here);
const runsFromWorkspace = !adminPath.startsWith("..") && !path.isAbsolute(adminPath);
const codeVersion = (head) =>
  workspace.gitOnce(["rev-parse", `${head}:${adminPath}`, `${head}:src/utils/imageOrder.js`, `${head}:src/utils/sidebar.js`])
    .then((out) => out.trim(), () => null);
const startedHead = runsFromWorkspace ? await workspace.heads().then(({ head }) => head, () => null) : null;
const startedCodeVersion = startedHead && (await codeVersion(startedHead));
// The admin's dependencies: when they change, a restart needs a yarn install first.
const depsVersion = (head) =>
  workspace.gitOnce(["rev-parse", `${head}:${adminPath}/package.json`, `${head}:${adminPath}/yarn.lock`]).then((out) => out.trim(), () => null);
const startedDepsVersion = startedHead && (await depsVersion(startedHead));
if (config.allowedUsers.size && config.host !== "127.0.0.1" && config.host !== "::1" && config.host !== "localhost") {
  console.warn("ADMIN_ALLOWED_USERS only means something behind tailscale serve: on a tailnet address any peer can send Tailscale-User-Login");
}

async function state() {
  const base = {
    version,
    busy: jobs.busy(),
    job: summary(jobs.job()),
    workspace: config.workspace,
    deployCommand: config.deployCommand.join(" "),
    preview: preview && { ...preview, stale: preview.version !== version },
    previewUrl: config.previewUrl,
    previewPort: config.previewPort,
    siteUrl: config.siteUrl,
  };
  try {
    await workspace.check({ duringJob: Boolean(jobs.busy()) });
    const heads = await workspace.heads();
    const [draft, history] = await Promise.all([workspace.draft(heads), workspace.history(heads)]);
    const restartNeeded = Boolean(startedCodeVersion) && (await codeVersion(heads.head)) !== startedCodeVersion;
    const depsChanged = Boolean(startedDepsVersion) && (await depsVersion(heads.head)) !== startedDepsVersion;
    // The content and its version read together, after the awaits: an edit
    // made meanwhile is in both or in neither (a browser compares them).
    const now = workspace.current();
    const sidebar = workspace.readSidebar();
    const thumbKeys = {};
    for (const file of now.gallery) thumbKeys[`gallery/${file}`] = thumbnailKey(workspace.file(GALLERY_DIR, file));
    for (const file of now.carouselFiles) thumbKeys[`carousel/${file}`] = thumbnailKey(workspace.file(CAROUSEL_DIR, file));
    for (const entry of sidebar.entries) {
      for (const cover of [entry, ...(entry.previousEditions ?? [])]) cover.thumbKey = thumbnailKey(workspace.file("public", cover.image));
    }
    return {
      ...base,
      version,
      preview: preview && { ...preview, stale: preview.version !== version },
      gallery: now.gallery,
      thumbKeys,
      carouselFiles: now.carouselFiles,
      carousel: now.carousel,
      carouselFocus: now.carouselFocus,
      focusChoices: FOCUS_CHOICES,
      focusDefault: DEFAULT_FOCUS_Y,
      sidebar,
      draft: { ...draft, message: commitMessage(draft) },
      history,
      mainCheck: workspace.mainCheck(),
      restartNeeded,
      depsChanged,
    };
  } catch (error) {
    const { message, code, params } = describeError(error);
    return { ...base, error: message, errorCode: code, errorParams: params };
  }
}

// Every open tab asks after every event, at the same moment.
const sharedState = shared(state);

function edited() {
  version++;
}

// Fetches main in the background (every few minutes, and when a page asks),
// so the page can say what was merged since. Not while a job runs: it fetches
// for itself, and a fetch must not move origin/main under its rebase.
// A check asked for while a job runs is made when it ends.
const MAIN_CHECK_INTERVAL = 10 * 60 * 1000;
let mainCheckPending = false;
function checkMain() {
  if (jobs.current) {
    mainCheckPending = true;
    return;
  }
  mainCheckPending = false;
  const done = workspace.checkMain();
  jobs.emit("state", {});
  done.then(() => jobs.emit("state", {}));
}
jobs.subscribe((event, job) => {
  if (event === "job" && job.status !== "running" && mainCheckPending) checkMain();
});
setInterval(checkMain, MAIN_CHECK_INTERVAL).unref();
checkMain();

// Runs a job step that may move the workspace's HEAD (a rebase): if the files
// changed, stale tabs get a 409 and the preview is out of date.
async function movingTree(fn) {
  const tree = await workspace.tree();
  try {
    return await fn();
  } finally {
    if ((await workspace.tree()) !== tree) edited();
  }
}

// Builds the preview of the draft at this version, aside, and swaps it in:
// a failed build keeps the last preview.
async function buildPreview(log, built, options) {
  const next = `${previewDir}.next`;
  const old = `${previewDir}.old`;
  await workspace.preview(log, next, options);
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(previewDir)) fs.renameSync(previewDir, old);
  fs.renameSync(next, previewDir);
  fs.rmSync(old, { recursive: true, force: true });
  preview = { version: built, builtAt: new Date().toISOString() };
  log("✓ Preview ready");
}

// ---- Request guards ----------------------------------------------------

function assertAllowed(req) {
  const host = (req.headers.host || "").toLowerCase().replace(/:\d+$/, "");
  if (!config.allowedHosts.has(host)) throw new HttpError(421, "unknown-host");
  const user = (req.headers["tailscale-user-login"] || "").toLowerCase();
  if (config.allowedUsers.size && !config.allowedUsers.has(user)) throw new HttpError(403, "not-allowed");
}

// Cross-site pages can't set a custom header without a CORS preflight, which
// this server never answers, so they can't trigger edits or deploys.
function assertSameOrigin(req) {
  if (req.headers["x-isuzu-admin"] !== "1") throw new HttpError(403, "missing-header");
  const origin = req.headers.origin;
  if (origin === undefined) return;
  let host = null;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    // "null" (sandboxed frames, some redirects) or garbage
  }
  if (host !== (req.headers.host || "").toLowerCase()) throw new HttpError(403, "cross-origin");
}

async function readJson(req) {
  if (!(req.headers["content-type"] || "").startsWith("application/json")) throw new HttpError(415, "expected-json");
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new HttpError(413, "request-too-large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}");
  } catch {
    throw new HttpError(400, "invalid-json");
  }
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

// Every draft edit: under the lock, against the draft version the browser
// based it on (ANY_VERSION: an edit that can't overwrite anything, such as
// adding uploads at the front).
const ANY_VERSION = Symbol("any version");
async function mutate(kind, seenVersion, apply, checkOptions = {}) {
  return jobs.withLock(kind, async () => {
    await workspace.check(checkOptions);
    if (seenVersion !== ANY_VERSION && seenVersion !== version) {
      throw new HttpError(409, "draft-changed");
    }
    const result = await apply();
    edited();
    return result;
  });
}

// A long job: takes the lock (a second one gets "Busy"), then checks the
// workspace, so a running deploy's rebase is never mistaken for a stuck one.
function startJob(kind, run) {
  return jobs.start(kind, async (log) => {
    await workspace.check();
    return run(log);
  });
}

// Receives a multipart upload into the spool, then applies it as an edit.
// A busy lock is reported before the upload is read.
async function withUpload(req, kind, limits, apply) {
  if (jobs.busy()) throw new HttpError(409, "busy", { kind: jobs.busy() });
  const upload = await receiveUploads(req, { tempDir: uploadDir, maxBytes: config.maxUploadBytes, ...limits });
  try {
    const { seenVersion = ANY_VERSION, apply: run } = apply(upload);
    return await mutate(kind, seenVersion, run);
  } finally {
    removeTemp(upload.files);
  }
}

// ---- Routes ------------------------------------------------------------

const routes = {
  "GET /api/state": async (req, res) => json(res, 200, await sharedState()),

  "GET /api/events": (req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const job = jobs.job();
    send("snapshot", { job: summary(job), log: job?.log ?? [] });
    const unsubscribe = jobs.subscribe(send);
    const keepAlive = setInterval(() => res.write(": keep-alive\n\n"), 25000);
    req.on("close", () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  },

  "POST /api/upload": async (req, res) => {
    const added = await withUpload(req, "upload", { maxFiles: config.maxUploadFiles }, ({ files }) => {
      if (!files.length) throw new HttpError(400, "no-files");
      return { apply: () => workspace.addUploads(files) };
    });
    json(res, 200, { added, version });
  },

  "PUT /api/order": async (req, res) => {
    const body = await readJson(req);
    await mutate("reorder", body.version, () => workspace.setOrder(body));
    json(res, 200, { version });
  },

  // { ref, focusY, version }: where a slide's picture is cut.
  "PUT /api/carousel/focus": async (req, res) => {
    const body = await readJson(req);
    await mutate("reorder", body.version, () => workspace.setCarouselFocus(body));
    json(res, 200, { version });
  },

  "POST /api/remove": async (req, res) => {
    const body = await readJson(req);
    await mutate("remove", body.version, () => workspace.removeUpload(body.file));
    json(res, 200, { version });
  },

  // Multipart: an "entry" JSON field ({ id?, link, description, version })
  // and an optional "image" file (required for a new entry). Editing an
  // entry needs the version its dialog was opened at; adding one doesn't.
  "POST /api/sidebar/entry": async (req, res) => {
    const saved = await withUpload(req, "sidebar", { maxFiles: 1, fieldNames: ["entry"] }, ({ files, fields }) => {
      let entry;
      try {
        entry = JSON.parse(fields.entry ?? "");
      } catch {
        throw new HttpError(400, "invalid-entry");
      }
      return {
        seenVersion: entry?.id === undefined ? ANY_VERSION : entry.version,
        apply: () => workspace.saveSidebarEntry(entry, files[0]),
      };
    });
    json(res, 200, { saved, version });
  },

  "PUT /api/sidebar": async (req, res) => {
    const body = await readJson(req);
    await mutate("sidebar", body.version, () => workspace.setSidebar(body));
    json(res, 200, { version });
  },

  "POST /api/sidebar/remove": async (req, res) => {
    const body = await readJson(req);
    await mutate("sidebar", body.version, () => workspace.removeSidebarEntry(body.id));
    json(res, 200, { version });
  },

  // Multipart: an "edition" JSON field ({ entryId, id?, link, title,
  // edition, version, checkVersion? }) and an optional "image" file (required
  // for a new one). Like entries, only an edit needs the version it was opened
  // at, unless checkVersion asks for it: moving a book's current edition,
  // which is saved along with the book and must not land on a draft changed
  // since (nor twice, when a retry follows a lost answer).
  "POST /api/sidebar/edition": async (req, res) => {
    const saved = await withUpload(req, "sidebar", { maxFiles: 1, fieldNames: ["edition"] }, ({ files, fields }) => {
      let edition;
      try {
        edition = JSON.parse(fields.edition ?? "");
      } catch {
        throw new HttpError(400, "invalid-edition");
      }
      return {
        seenVersion: edition?.id === undefined && edition?.checkVersion !== true ? ANY_VERSION : edition.version,
        apply: () => workspace.saveEdition(edition?.entryId, edition, files[0]),
      };
    });
    json(res, 200, { saved, version });
  },

  "PUT /api/sidebar/editions": async (req, res) => {
    const body = await readJson(req);
    await mutate("sidebar", body.version, () => workspace.setEditionOrder(body.entryId, body.order));
    json(res, 200, { version });
  },

  "POST /api/sidebar/edition/remove": async (req, res) => {
    const body = await readJson(req);
    await mutate("sidebar", body.version, () => workspace.removeEdition(body.entryId, body.id));
    json(res, 200, { version });
  },

  "POST /api/discard": async (req, res) => {
    const body = await readJson(req);
    // Discard also gets the workspace out of a rebase left in progress.
    await mutate("discard", body.version, () => workspace.discard(), { allowRebase: true });
    json(res, 200, { version });
  },

  "POST /api/preview": async (req, res) => {
    const built = version;
    json(res, 202, startJob("preview", (log) => buildPreview(log, built)));
  },

  // Fetches main now; the page hears the result as a "state" event.
  "POST /api/main/check": async (req, res) => {
    checkMain();
    json(res, 202, {});
  },

  // Rebases the saved commits onto main (never pushes), then rebuilds the
  // preview, so what was merged can be seen before a deploy.
  "POST /api/update": async (req, res) => {
    json(res, 202, startJob("update", async (log) => {
      const result = await movingTree(() => workspace.update(log));
      if (!result.updated) return result;
      // update() has just run install and build-images.
      await buildPreview(log, version, { prepared: true }).catch((error) => {
        throw wrapError("update-preview-failed", error);
      });
      return result;
    }));
  },

  "POST /api/save": async (req, res) => {
    const { message } = await readJson(req);
    if (typeof message !== "string" || !message.trim() || message.length > 10000) throw new HttpError(400, "message-required");
    json(res, 202, startJob("save", (log) => workspace.save(log, message.trim())));
  },

  "POST /api/deploy": async (req, res) => {
    // A rebase onto a newer main changes the files the preview was built from.
    json(res, 202, startJob("deploy", (log) => movingTree(() => workspace.deploy(log))));
  },
};

const IMAGE_ROUTE = /^\/(?:thumb|image)\/(gallery|carousel)\/([^/]+)$/;
const ENTRY_IMAGE_ROUTE = /^\/(?:thumb|image)\/sidebar\/([a-z0-9-]+)$/;
const EDITION_IMAGE_ROUTE = /^\/(?:thumb|image)\/edition\/([a-z0-9-]+)\/([a-z0-9-]+)$/;

async function sendImage(res, pathname, source) {
  if (pathname.startsWith("/image/")) return sendFile(res, source);
  return sendFile(res, await thumbnail(source, thumbDir), { cache: "private, max-age=3600" });
}

// The admin's pages run only their own scripts: nothing inline, nothing
// from elsewhere. Images may come from https (markdown in the preview).
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: https:; connect-src 'self'; " +
  "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

function sendAsset(res, name, body) {
  res.writeHead(200, {
    "Content-Type": contentType(name === "/" ? "/index.html" : name),
    "Content-Length": body.length,
    "Cache-Control": "no-cache",
    "Content-Security-Policy": CSP,
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

async function handleAdmin(req, res) {
  assertAllowed(req);
  const { pathname } = new URL(req.url, "http://localhost");
  if (req.method !== "GET" && req.method !== "HEAD") assertSameOrigin(req);

  const route = routes[`${req.method} ${pathname}`];
  if (route) return route(req, res);

  const image = req.method === "GET" && IMAGE_ROUTE.exec(pathname);
  if (image) {
    const folder = image[1] === "gallery" ? GALLERY_DIR : CAROUSEL_DIR;
    let name;
    try {
      name = decodeURIComponent(image[2]);
    } catch {
      throw new HttpError(400, "bad-file-name");
    }
    // Only a file that is listed in the folder: no separators, no dot names.
    const list = fs.readdirSync(workspace.file(folder), { withFileTypes: true });
    if (!isImageFile(name) || !list.some((entry) => entry.isFile() && entry.name === name)) throw new HttpError(404, "no-image");
    return sendImage(res, pathname, workspace.file(folder, name));
  }

  // A sidebar entry's image, by entry id (the content file was validated).
  const entryImage = req.method === "GET" && ENTRY_IMAGE_ROUTE.exec(pathname);
  if (entryImage) {
    const entry = workspace.readSidebar().entries.find((e) => e.id === entryImage[1]);
    if (!entry || !fs.existsSync(workspace.file("public", entry.image))) throw new HttpError(404, "no-image");
    return sendImage(res, pathname, workspace.file("public", entry.image));
  }

  // A previous edition's cover, by entry and edition id.
  const editionImage = req.method === "GET" && EDITION_IMAGE_ROUTE.exec(pathname);
  if (editionImage) {
    const entry = workspace.readSidebar().entries.find((e) => e.id === editionImage[1]);
    const edition = entry?.previousEditions?.find((e) => e.id === editionImage[2]);
    if (!edition || !fs.existsSync(workspace.file("public", edition.image))) throw new HttpError(404, "no-image");
    return sendImage(res, pathname, workspace.file("public", edition.image));
  }

  if (pathname === "/favicon.ico") return res.writeHead(204).end();
  if (req.method === "GET" && pathname === "/vendor/markdown-to-jsx.js") return sendAsset(res, pathname, markdownModule());
  if ((req.method === "GET" || req.method === "HEAD") && ASSETS.has(pathname)) return sendAsset(res, pathname, ASSETS.get(pathname));
  throw new HttpError(404, "not-found");
}

function handler(handle) {
  return (req, res) => {
    Promise.resolve().then(() => handle(req, res)).catch((error) => {
      if (!(error instanceof HttpError)) console.error(error);
      if (res.headersSent) return res.end();
      // error: the English text; the page shows code and params in its language.
      const { message, code, params } = describeError(error);
      json(res, error.status || 500, { error: message, code, params });
    });
  };
}

const WAIT_PAGE = (lang, key) => `<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta http-equiv="refresh" content="2">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${translate(lang, "previewPage.title")}</title>
<body style="font:16px system-ui;display:grid;place-items:center;height:90vh;margin:0 16px;color:#555;text-align:center">${translate(lang, key)}</body></html>`;

// The admin's language (a cookie it sets, shared across this host's ports),
// else the browser's.
function pageLang(req) {
  const cookie = /(?:^|;\s*)isuzu-admin-lang=(ja|en)(?:;|$)/.exec(req.headers.cookie || "");
  if (cookie) return cookie[1];
  return matchLang((req.headers["accept-language"] || "").split(",").map((tag) => tag.split(";")[0]));
}

function handlePreview(req, res) {
  assertAllowed(req);
  // Page loads (not assets) wait while a build replaces the files.
  const pageLoad = req.method === "GET" && (req.headers.accept || "").includes("text/html");
  const waiting = ["preview", "update"].includes(jobs.busy()) ? "previewPage.building" : !preview ? "previewPage.none" : null;
  if (pageLoad && waiting) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(WAIT_PAGE(pageLang(req), waiting));
  }
  return serveStatic(previewDir, req, res, { spa: true });
}

http.createServer(handler(handleAdmin)).listen(config.port, config.host, () => {
  console.log(`isuzu admin on http://${config.host}:${config.port}/ (workspace ${config.workspace})`);
});
http.createServer(handler(handlePreview)).listen(config.previewPort, config.host, () => {
  console.log(`site preview on http://${config.host}:${config.previewPort}/`);
});
