import { lang, onLangChange, rich, setLang, t, translatePage } from "./i18n/index.js";
import { renderMarkdown } from "./markdown.js";
import { keptList } from "./tiles.js";

const $ = (id) => document.getElementById(id);
let state = null;
let logLines = [];
let logJobId = null;
let showLog = false;
let pendingFocus = null;

// ---- Server ----------------------------------------------------------------

// A server error ({ error, code, params }) shown in the page's language. The
// English message is the fallback for a code this page doesn't know. An answer
// without one (a proxy's error page) gets fallbackCode.
class ApiError extends Error {
  constructor(data, fallbackCode, status) {
    const coded = data.code || data.error ? data : { code: fallbackCode, params: { status } };
    super(data.error || t(`error.${fallbackCode}`, { status }));
    this.code = coded.code;
    this.params = coded.params;
  }
}

// A translated label, or fallback when this page doesn't know the key (a tab
// from before the server was updated).
const label = (key, fallback, params) => (t.has(key) ? t(key, params) : fallback);

function errorText({ code, params = {}, message }) {
  if (!code || !t.has(`error.${code}`)) return message;
  // The lock holder is a job kind: name it in this language too.
  if (params.kind && !t.has(`kind.${params.kind}`)) return message;
  const shown = params.kind ? { ...params, kind: t(`kind.${params.kind}`) } : { ...params };
  // An error that wraps another (causeCode, causeParams; cause: its English text).
  if (params.causeCode) shown.cause = errorText({ code: params.causeCode, params: params.causeParams, message: params.cause });
  return t(`error.${code}`, shown);
}

// Fetch's own failure (the server is down) is a TypeError in English.
const networkError = () => new ApiError({ code: "network", error: t("error.network") });

// body: an object sent as JSON, or FormData (a multipart upload).
async function api(method, url, body) {
  const headers = { "X-Isuzu-Admin": "1" };
  const form = body instanceof FormData;
  if (body !== undefined && !form) headers["Content-Type"] = "application/json";
  const res = await fetch(url, { method, headers, body: body === undefined || form ? body : JSON.stringify(body) }).catch(() => {
    throw networkError();
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data, "request-failed", res.status);
  return data;
}

// Draft edits go one at a time, each with the version the previous one
// returned, so quick successive edits don't trip the stale-tab check.
let edits = Promise.resolve();
let pendingEdits = 0; // queued or in flight: refreshes wait for them
let latestVersion = 0; // the newest draft version any response has shown
// The version a response returned (also each one of a queued call that
// makes several edits).
function noteVersion(version) {
  if (typeof version !== "number") return;
  latestVersion = Math.max(latestVersion, version);
  // Each edit bumps the version by one: anything else means another tab
  // edited in between, and the refresh will bring its changes.
  if (state && version === state.version + 1) state.version = version;
}
function queue(send) {
  pendingEdits++;
  const next = edits.then(async () => {
    const result = await send();
    noteVersion(result?.version);
    return result;
  });
  edits = next.catch(() => {}).finally(() => {
    if (--pendingEdits === 0 && refreshAgain) {
      refreshAgain = false;
      refresh();
    }
  });
  return next;
}
// version: what the edit was based on, when that isn't simply the latest
// state (a heading typed in while another tab changed it).
const edit = (method, url, body, version) =>
  queue(async () => api(method, url, { ...body, version: version === undefined ? state.version : await version }));

// One state request at a time. A refresh asked for while one is in flight
// runs again after it: the first may predate the edit that asked.
let refreshing = null;
let refreshAgain = false;
function refresh() {
  // While edits are pending, the state on screen is ahead of the server's:
  // fetch once they are done instead.
  if (refreshing || pendingEdits > 0) {
    refreshAgain = true;
    return refreshing ?? Promise.resolve();
  }
  refreshing = api("GET", "/api/state")
    .then((next) => {
      // Sent before an edit that has since answered, or one started meanwhile.
      if (next.version < latestVersion || pendingEdits > 0) {
        refreshAgain = true;
        return;
      }
      latestVersion = next.version;
      state = next;
      render();
    })
    .catch((error) => toast(() => errorText(error), true))
    .finally(() => {
      refreshing = null;
      if (refreshAgain) {
        refreshAgain = false;
        refresh();
      }
    });
  return refreshing;
}

// done: the toast for a success (see toast()).
async function act(promise, done) {
  try {
    const result = await promise;
    if (done) toast(done);
    return result;
  } catch (error) {
    toast(() => errorText(error), true);
  } finally {
    await refresh();
  }
}

function events() {
  const source = new EventSource("/api/events");
  source.addEventListener("snapshot", (e) => {
    const { job, log } = JSON.parse(e.data);
    logJobId = job?.id ?? null;
    logLines = log;
    renderLog();
  });
  source.addEventListener("job", (e) => {
    const job = JSON.parse(e.data);
    if (job.id !== logJobId) {
      logJobId = job.id;
      logLines = [];
      showLog = true;
      renderLog();
    }
    if (state) state.job = job;
    renderJob();
    if (job.status !== "running") refresh();
  });
  source.addEventListener("log", (e) => {
    const { id, line } = JSON.parse(e.data);
    if (id !== logJobId) return;
    logLines.push(line);
    appendLog(line);
  });
  source.addEventListener("state", () => refresh());
  source.onerror = () => {}; // EventSource reconnects by itself
  source.onopen = () => refresh();
}

// ---- Helpers ---------------------------------------------------------------

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false || value === null) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "class") node.className = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

// message: a function returning the text, so a language switch can redraw it.
let toastTimer;
let toastMessage = null;
function toast(message, bad = false) {
  const node = $("toast");
  toastMessage = message;
  node.textContent = message();
  node.className = `toast${bad ? " bad" : ""}`;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (node.hidden = true), bad ? 7000 : 3000);
}

function renderToast() {
  if (!$("toast").hidden && toastMessage) $("toast").textContent = toastMessage();
}

const busy = () => Boolean(state?.busy) || Boolean(state?.error);
const thumb = (ref) => `/thumb/${ref.split("/").map(encodeURIComponent).join("/")}?v=${state.thumbKeys[ref]}`;
const image = (ref) => `/image/${ref.split("/").map(encodeURIComponent).join("/")}`;
const short = (sha) => sha.slice(0, 7);

function ago(iso) {
  const seconds = (Date.now() - new Date(iso)) / 1000;
  const relative = new Intl.RelativeTimeFormat(lang, { style: "short" });
  if (seconds < 90) return t("time.justNow");
  if (seconds < 5400) return relative.format(-Math.round(seconds / 60), "minute");
  if (seconds < 129600) return relative.format(-Math.round(seconds / 3600), "hour");
  return new Date(iso).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" });
}

const list = (items) => items.join(t("common.listSeparator"));

function previewUrl() {
  return state?.previewUrl || `${location.protocol}//${location.hostname}:${state?.previewPort ?? 8972}/`;
}

// ---- Edits -----------------------------------------------------------------

function move(list, item, to) {
  const next = list.filter((x) => x !== item);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item);
  return next;
}

async function saveOrder(gallery, carousel, focus) {
  pendingFocus = focus;
  // Optimistic: show the new order at once, the server confirms it.
  Object.assign(state, { gallery, carousel });
  render();
  await act(edit("PUT", "/api/order", { gallery, carousel }));
}

// Where a slide's picture is cut on a computer (see carouselFocus in
// src/utils/imageOrder.js).
async function saveFocus(ref, focusY) {
  pendingFocus = `slide:${ref}:focus`;
  state.carouselFocus = { ...state.carouselFocus, [ref]: focusY };
  render();
  await act(edit("PUT", "/api/carousel/focus", { ref, focusY }));
}

function toggleSlide(ref) {
  const carousel = state.carousel.includes(ref) ? state.carousel.filter((r) => r !== ref) : [...state.carousel, ref];
  saveOrder(state.gallery, carousel, `${ref}:star`);
}

function upload(fileList) {
  const files = [...fileList].filter((file) => /^image\/(jpeg|png|webp)$/.test(file.type));
  if (!files.length) return toast(() => t("toast.onlyImages"), true);
  const skipped = fileList.length - files.length;
  if (skipped) toast(() => t("toast.skipping", { n: skipped }), true);
  const form = new FormData();
  for (const file of files) form.append("files", file, file.name);
  // XHR for the upload progress, which fetch doesn't report.
  const send = () => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/upload");
    xhr.setRequestHeader("X-Isuzu-Admin", "1");
    xhr.upload.onprogress = (e) => {
      const percent = Math.round((e.loaded / e.total) * 100);
      if (e.lengthComputable) toast(() => t("toast.uploading", { n: files.length, percent }));
    };
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        // not JSON (a proxy error page)
      }
      if (xhr.status === 200) resolve(data);
      else reject(new ApiError(data, "upload-failed", xhr.status));
    };
    xhr.onerror = () => reject(networkError());
    xhr.send(form);
  });
  queue(send).then((data) => toast(() => t("toast.added", { list: list(data.added) })), (error) => toast(() => errorText(error), true)).finally(refresh);
}

// ---- Rendering -------------------------------------------------------------

function render() {
  $("live-link").href = state.siteUrl;
  $("live-link").hidden = false;
  renderStatus();
  renderJob();
  renderGrid();
  const locked = busy();
  for (const id of ["preview", "save", "deploy", "discard", "add-entry", "heading-ja", "heading-en"]) $(id).disabled = locked;
  $("add").classList.toggle("disabled", locked);
  $("save").disabled ||= !state.draft?.dirty;
  // Discard stays available when the workspace can't be read (say a
  // hand-edited content file): resetting it is the way out.
  $("discard").disabled = Boolean(state.busy) || !(state.draft?.dirty || state.error);
  const banner = state.error
    ? [errorText({ code: state.errorCode, params: state.errorParams, message: state.error })]
    : state.restartNeeded ? rich(state.depsChanged ? "banner.restartDeps" : "banner.restart") : null;
  $("error").hidden = !banner;
  $("error").replaceChildren(...(banner ?? []));
  document.body.classList.toggle("locked", locked);
  for (const sortable of sortables) sortable.option("disabled", locked);
}

function renderStatus() {
  const { draft, history, preview } = state;
  if (!draft) return $("status").replaceChildren();
  const changes = [
    draft.added.length && t("change.added", { n: draft.added.length, list: list(draft.added) }),
    draft.removed.length && t("change.removed", { n: draft.removed.length, list: list(draft.removed) }),
    draft.reordered && t("change.reordered"),
    draft.slidesAdded.length && t("change.slidesAdded", { list: list(draft.slidesAdded) }),
    draft.slidesRemoved.length && t("change.slidesRemoved", { list: list(draft.slidesRemoved) }),
    draft.carouselReordered && t("change.carouselReordered"),
    draft.slidesRefocused?.length && t("change.slidesRefocused", { list: list(draft.slidesRefocused) }),
    draft.entriesAdded.length && t("change.entriesAdded", { list: list(draft.entriesAdded) }),
    draft.entriesEdited.length && t("change.entriesEdited", { list: list(draft.entriesEdited) }),
    draft.entriesRemoved.length && t("change.entriesRemoved", { list: list(draft.entriesRemoved) }),
    draft.entriesReordered && t("change.entriesReordered"),
    draft.headingChanged && t("change.headingChanged"),
    draft.editionsAdded.length && t("change.editionsAdded", { list: list(draft.editionsAdded) }),
    draft.editionsEdited.length && t("change.editionsEdited", { list: list(draft.editionsEdited) }),
    draft.editionsRemoved.length && t("change.editionsRemoved", { list: list(draft.editionsRemoved) }),
    draft.editionsReordered.length && t("change.editionsReordered", { list: list(draft.editionsReordered) }),
  ].filter(Boolean);
  const previewText = !preview
    ? t("status.noPreview")
    : t(preview.stale ? "status.previewStale" : "status.previewFresh", { ago: ago(preview.builtAt) });

  const cards = [
    el("div", { class: `card ${draft.dirty ? "draft" : "idle"}` },
      el("h3", {}, t(draft.dirty ? "status.draftDirty" : "status.draft")),
      draft.dirty
        ? el("ul", {}, (changes.length ? changes : [t("status.manifestsOnly")]).map((c) => el("li", {}, c)))
        : el("div", { class: "muted" }, t("status.noChanges")),
      draft.other.length ? el("div", { class: "muted" }, t("status.otherChanges", { list: list(draft.other) })) : null,
      el("div", { class: "muted" }, previewText, " ", el("a", { href: previewUrl(), target: "isuzu-preview" }, t("common.openPreview")))),
    el("div", { class: `card ${history.notDeployed.length ? "saved" : "idle"}` },
      el("h3", {}, t("status.saved")),
      history.notDeployed.length
        ? el("ul", {}, history.notDeployed.slice(0, 6).map((c) => el("li", {}, `${short(c.sha)} ${c.subject}`)),
            history.notDeployed.length > 6 ? el("li", {}, t("status.more", { n: history.notDeployed.length - 6 })) : null)
        : el("div", { class: "muted" }, history.notDeployedBase ? t("status.nothingSavedSince", { base: history.notDeployedBase }) : t("status.nothingSavedSinceDeploy")),
      history.notPushed ? el("div", { class: "muted" }, t("status.notPushed", { n: history.notPushed })) : null),
    el("div", { class: `card ${history.deployed ? "live" : "idle"}` },
      el("h3", {}, t("status.live")),
      history.deployed
        ? el("div", {}, `${short(history.deployed.sha)} ${history.deployed.subject}`, el("div", { class: "muted" }, t("status.deployedAt", { ago: ago(history.deployed.at) })))
        : el("div", { class: "muted" }, t("status.notDeployedYet")),
      history.deployed?.diverged ? el("div", { class: "muted" }, t("status.diverged")) : null),
    mainCard(),
  ];
  $("status").replaceChildren(...cards);
}

// What was merged on GitHub's main since the workspace last took it in (code
// PRs: Deploy and Update bring them in), and the Update button.
function mainCard() {
  const { history, mainCheck, draft } = state;
  const behind = history.behind;
  const changes = behind?.changes ?? [];
  const check = mainCheck.checking
    ? t("status.checking")
    : mainCheck.error
      ? t("status.checkFailed", { error: errorText(mainCheck.error), ago: ago(mainCheck.at) })
      : mainCheck.at ? t("status.checkedAt", { ago: ago(mainCheck.at) }) : t("status.notChecked");
  return el("div", { class: `card ${behind?.count ? "main" : "idle"}` },
    el("h3", {}, t("status.main")),
    !behind
      ? el("div", { class: "muted" }, t("status.noUpstream"))
      : behind.count
        ? [
            el("div", {}, t("status.behind", { n: behind.count })),
            el("ul", {}, changes.slice(0, 6).map((c) => el("li", {}, c.pr ? `#${c.pr} ${c.title}` : `${short(c.sha)} ${c.title}`)),
              changes.length > 6 ? el("li", {}, t("status.more", { n: changes.length - 6 })) : null),
            el("div", { class: "card-actions" },
              el("button", { type: "button", id: "update", class: "primary", onclick: update, disabled: busy() || draft.dirty }, t("actions.update"))),
            el("div", { class: "muted" }, t(draft.dirty ? "status.updateNeedsSave" : "status.updateHint")),
          ]
        : el("div", { class: "muted" }, t("status.upToDate")),
    el("div", { class: "muted" }, check, " ",
      el("button", { type: "button", class: "link", onclick: checkMain, disabled: mainCheck.checking || Boolean(state.busy) }, t("status.checkNow"))));
}

// The public site (ADMIN_SITE_URL), in a new tab.
function liveLink(key) {
  return el("a", { href: state.siteUrl, target: "_blank", rel: "noopener noreferrer" }, t(key));
}

function renderJob() {
  const job = state?.job;
  $("job").hidden = !job;
  if (!job) return;
  $("job").className = `job ${job.status}`;
  const name = label(`job.${job.kind}`, job.kind);
  $("job-title").textContent =
    job.status === "running" ? t("job.running", { name })
    : job.status === "succeeded" && job.kind === "update" && job.result && !job.result.updated ? t("job.updateNothing", { ago: ago(job.finishedAt) })
    : job.status === "succeeded" ? t("job.succeeded", { name, ago: ago(job.finishedAt) })
    // Updated, but no preview: not "update failed".
    : job.errorCode === "update-preview-failed" ? `✗ ${errorText({ code: job.errorCode, params: job.errorParams, message: job.error })}`
    : t("job.failed", { name, error: errorText({ code: job.errorCode, params: job.errorParams, message: job.error }) });
  $("job-step").textContent = job.status === "running" && job.step ? label(`step.${job.step.code}`, job.step.code, job.step.params) : "";
  const links = [];
  if ((job.kind === "preview" || (job.kind === "update" && job.result?.updated)) && job.status === "succeeded") links.push(el("a", { href: previewUrl(), target: "isuzu-preview" }, t("common.openPreview")));
  if (job.kind === "deploy" && job.status === "succeeded") {
    links.push(liveLink("common.openLiveSite"), el("span", { class: "muted" }, t("job.liveDelay")));
  }
  $("job-links").replaceChildren(...links);
  if (job.status === "failed") showLog = true;
  $("job-log").hidden = !showLog;
  $("job-toggle").textContent = t(showLog ? "job.hideLog" : "job.showLog");
}

function renderLog() {
  $("job-log").textContent = logLines.length ? `${logLines.join("\n")}\n` : "";
  $("job-log").scrollTop = $("job-log").scrollHeight;
}

function appendLog(line) {
  const log = $("job-log");
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  log.append(`${line}\n`);
  if (atBottom) log.scrollTop = log.scrollHeight;
}

function controlButton(label, title, onclick, disabled, key) {
  return el("button", { type: "button", title, "aria-label": title, onclick, disabled, "data-key": key }, label);
}

// The tiles and the sidebar entries stay on the page while they show the same
// (see tiles.js), longer than the state they were built from: their buttons
// read `state` when they are clicked.
function galleryTile(file, index) {
  const ref = `gallery/${file}`;
  const { gallery, carousel, draft } = state;
  const inCarousel = carousel.includes(ref);
  const isNew = draft.added.includes(file);
  const last = gallery.length - 1;
  const moveTo = (to, key) => () => saveOrder(move(state.gallery, file, to), state.carousel, `${ref}:${key}`);
  return el("div", { class: `tile${isNew ? " new" : ""}${inCarousel ? " in-carousel" : ""}`, "data-id": file },
    el("img", { class: "thumb", src: thumb(ref), alt: file, loading: "lazy", draggable: "false" }),
    isNew ? el("span", { class: "badge" }, t("tile.new")) : null,
    isNew ? el("button", { type: "button", class: "remove", title: t("tile.remove", { file }), "aria-label": t("tile.remove", { file }), onclick: () => remove(file) }, "×") : null,
    el("div", { class: "meta" }, el("span", { class: "index" }, `${index + 1}`), el("a", { class: "name", href: image(ref), target: "_blank", title: file }, file)),
    el("div", { class: "controls" },
      starButton(ref, file, inCarousel ? "★" : "☆"),
      controlButton("⤒", t("tile.moveTop", { file }), moveTo(0, "top"), index === 0, `${ref}:top`),
      controlButton("‹", t("tile.moveEarlier", { file }), moveTo(index - 1, "up"), index === 0, `${ref}:up`),
      controlButton("›", t("tile.moveLater", { file }), moveTo(index + 1, "down"), index === last, `${ref}:down`)));
}

function slideTile(ref, index) {
  const last = state.carousel.length - 1;
  const moveTo = (to, key) => () => saveOrder(state.gallery, move(state.carousel, ref, to), `slide:${ref}:${key}`);
  // A slide just added (shown before the server answers) has the default.
  const focusY = state.carouselFocus?.[ref] ?? state.focusDefault;
  return el("div", { class: "tile", "data-id": ref },
    el("img", { class: "thumb", src: thumb(ref), alt: ref, loading: "lazy", draggable: "false" }),
    el("div", { class: "meta" }, el("span", { class: "index" }, `${index + 1}`), el("span", { class: "name", title: ref }, ref)),
    el("div", { class: "controls" },
      controlButton("‹", t("slide.moveEarlier", { ref }), moveTo(index - 1, "up"), index === 0, `slide:${ref}:up`),
      controlButton("›", t("slide.moveLater", { ref }), moveTo(index + 1, "down"), index === last, `slide:${ref}:down`),
      controlButton("✕", t("slide.remove", { ref }), () => toggleSlide(ref), false, `slide:${ref}:remove`)),
    el("label", { class: "focus", title: t("slide.focusHint") },
      el("span", {}, t("slide.focus")),
      el("select", {
        "aria-label": t("slide.focusNamed", { ref }),
        "data-key": `slide:${ref}:focus`,
        disabled: busy(),
        onchange: (event) => saveFocus(ref, Number(event.target.value)),
      }, focusOptions(focusY))));
}

// The menu's choices, plus the slide's own value when the order file was
// edited by hand to one the menu doesn't offer (so the menu shows the truth).
function focusOptions(focusY) {
  const choices = state.focusChoices ?? [];
  const options = choices.map((y) => el("option", { value: String(y), selected: y === focusY }, t(`slide.focus${y}`)));
  if (typeof focusY === "number" && !choices.includes(focusY)) {
    options.push(el("option", { value: String(focusY), selected: true, disabled: true }, t("slide.focusOther", { value: focusY })));
  }
  return options;
}

// ☆ / ★: adds the image to the carousel, or takes it out.
function starButton(ref, file, label) {
  const inCarousel = state.carousel.includes(ref);
  return el("button", {
    type: "button",
    class: "star",
    "aria-pressed": String(inCarousel),
    title: t(inCarousel ? "tile.removeFromCarousel" : "tile.addToCarousel"),
    "aria-label": t(inCarousel ? "tile.removeFromCarouselNamed" : "tile.addToCarouselNamed", { file }),
    onclick: () => toggleSlide(ref),
    "data-key": `${ref}:star`,
  }, label);
}

function extraTile(file) {
  const ref = `carousel/${file}`;
  const inCarousel = state.carousel.includes(ref);
  return el("div", { class: `tile${inCarousel ? " in-carousel" : ""}` },
    el("img", { class: "thumb", src: thumb(ref), alt: file, loading: "lazy" }),
    el("div", { class: "meta" }, el("a", { class: "name", href: image(ref), target: "_blank", title: file }, file)),
    el("div", { class: "controls" }, starButton(ref, file, t(inCarousel ? "tile.inCarousel" : "tile.notInCarousel"))));
}

const drawGallery = keptList($("gallery"));
const drawCarousel = keptList($("carousel"));
const drawExtras = keptList($("extras"));
const drawEntries = keptList($("entries"));

function renderGrid() {
  if (!state.gallery) return;
  renderSidebar();
  const held = document.activeElement;
  const heldKey = ["gallery", "carousel", "extras"].some((id) => $(id).contains(held)) ? held.getAttribute("data-key") : null;
  const { gallery, carousel, carouselFocus, focusDefault, focusChoices, draft } = state;
  const slides = new Set(carousel);
  const added = new Set(draft.added);
  drawGallery(gallery.map((file, i) => ({
    key: file,
    shows: [lang, i, i === gallery.length - 1, slides.has(`gallery/${file}`), added.has(file), state.thumbKeys[`gallery/${file}`]],
    build: () => galleryTile(file, i),
  })));
  drawCarousel(carousel.map((ref, i) => ({
    key: ref,
    shows: [lang, busy(), i, i === carousel.length - 1, carouselFocus?.[ref] ?? focusDefault, focusChoices, state.thumbKeys[ref]],
    build: () => slideTile(ref, i),
  })));
  $("carousel-empty").hidden = state.carousel.length > 0;
  drawExtras(state.carouselFiles.map((file) => ({ key: file, shows: [lang, slides.has(`carousel/${file}`), state.thumbKeys[`carousel/${file}`]], build: () => extraTile(file) })));
  // Keep keyboard focus on the control that was used (or its neighbour), and
  // on the one that had it across a later re-render (the refresh after an edit).
  const key = pendingFocus ?? heldKey;
  if (key) {
    const target = document.querySelector(`[data-key="${CSS.escape(key)}"]:not(:disabled)`);
    target?.focus({ preventScroll: !pendingFocus });
    pendingFocus = null;
  }
}

// ---- Sidebar entries -------------------------------------------------------

const LANGS = ["ja", "en"];
const otherLang = (code) => (code === "ja" ? "en" : "ja");

async function saveSidebar(changes, focus, version) {
  pendingFocus = focus;
  const byId = new Map(state.sidebar.entries.map((entry) => [entry.id, entry]));
  state.sidebar = { heading: changes.heading ?? state.sidebar.heading, entries: changes.order.map((id) => byId.get(id)) };
  render();
  await act(edit("PUT", "/api/sidebar", changes, version));
}

const sidebarOrder = () => state.sidebar.entries.map((entry) => entry.id);
const headingInputs = () => ({ ja: $("heading-ja").value, en: $("heading-en").value });

// A description styled like the site's book text (components/organisms/Sidebar):
// the first paragraph a small grey lead-in, each **bold** part a title line,
// and the list of links in a row, each with ↗.
const bookText = (text) => el("div", { class: "book-text" }, renderMarkdown(text));

// What a new description looks like, in the description's own language (see
// "Sidebar" in admin/README.md), shown in the empty fields.
const DESCRIPTION_EXAMPLE = {
  ja: "私が書いた〇〇の本です。\n\n**書名**\n\n- [Amazon](https://…)\n- [その他の購入先](https://…)",
  en: "Check out my book on …!\n\n**Title**\n\n- [Amazon Japan](https://…)\n- [Other retailers](https://…)",
};

// code: the description's language, not the page's.
function description(entry, code) {
  const text = entry.description[code];
  return el("div", { class: "md-preview small" },
    el("span", { class: "lang" }, t(`lang.${code}`)),
    text.trim() ? bookText(text) : el("p", { class: "muted" }, t("entry.emptyLang", { other: t(`lang.${otherLang(code)}`) })));
}

function entryCard(entry, index) {
  const last = state.sidebar.entries.length - 1;
  const moveTo = (to, key) => () => saveSidebar({ order: move(sidebarOrder(), entry.id, to) }, `entry:${entry.id}:${key}`);
  return el("div", { class: "entry", "data-id": entry.id },
    el("div", { class: "entry-handle", title: t("entry.dragToReorder") },
      el("img", { class: "entry-thumb", src: `/thumb/sidebar/${entry.id}?v=${entry.thumbKey}`, alt: "", draggable: "false" })),
    el("div", { class: "entry-body" },
      el("div", { class: "entry-meta" },
        el("span", { class: "index" }, `${index + 1}`),
        el("strong", {}, entry.id),
        entry.link
          ? el("a", { href: entry.link, target: "_blank", rel: "noopener noreferrer" }, entry.link)
          : el("span", { class: "muted" }, t("entry.noLink"))),
      el("div", { class: "entry-langs" }, description(entry, "ja"), description(entry, "en"))),
    el("div", { class: "entry-controls" },
      controlButton("⤒", t("entry.moveTop", { id: entry.id }), moveTo(0, "top"), index === 0, `entry:${entry.id}:top`),
      controlButton("↑", t("entry.moveUp", { id: entry.id }), moveTo(index - 1, "up"), index === 0, `entry:${entry.id}:up`),
      controlButton("↓", t("entry.moveDown", { id: entry.id }), moveTo(index + 1, "down"), index === last, `entry:${entry.id}:down`),
      el("button", { type: "button", "aria-label": t("entry.editNamed", { id: entry.id }), onclick: () => openEntry(entry), disabled: busy() }, t("entry.edit")),
      el("button", { type: "button", class: "danger", "aria-label": t("entry.removeNamed", { id: entry.id }), onclick: () => removeEntry(entry), disabled: busy() }, t("entry.remove"))),
    editionsBlock(entry));
}

function renderSidebar() {
  const { heading, entries } = state.sidebar;
  for (const code of LANGS) {
    const input = $(`heading-${code}`);
    if (document.activeElement !== input) input.value = heading[code];
  }
  drawEntries(entries.map((entry, i) => ({ key: entry.id, shows: [lang, busy(), i, i === entries.length - 1, entry], build: () => entryCard(entry, i) })));
  $("entries-empty").hidden = entries.length > 0;
}

async function removeEntry(entry) {
  const editions = entry.previousEditions?.length ?? 0;
  if (!confirm(editions ? t("entry.confirmRemoveWithEditions", { id: entry.id, n: editions }) : t("entry.confirmRemove", { id: entry.id }))) return;
  await act(edit("POST", "/api/sidebar/remove", { id: entry.id }), () => t("toast.removed", { name: entry.id }));
}

// The add / edit dialog. entryImage: a newly chosen File, if any.
let editing = null;
let editingVersion = null; // the draft version the edited entry was read at
let entryImage = null;
let entryMove = null; // see openEntry

const isImage = (file) => Boolean(file) && /^image\/(jpeg|png|webp)$/.test(file.type);

function setEntryImage(file) {
  if (!isImage(file)) return toast(() => t("toast.chooseImage"), true);
  entryImage = file;
  showDialogImage("entry", URL.createObjectURL(file));
}

// The image of the entry or edition dialog (prefix "entry" or "edition").
function showDialogImage(prefix, src) {
  const img = $(`${prefix}-image-preview`);
  if (img.src.startsWith("blob:")) URL.revokeObjectURL(img.src);
  img.hidden = !src;
  if (src) img.src = src;
  else img.removeAttribute("src");
  renderImageHint(prefix);
}

function renderImageHint(prefix) {
  $(`${prefix}-image-hint`).replaceChildren(...rich($(`${prefix}-image-preview`).hidden ? "entryDialog.imageHint" : "entryDialog.replaceHint"));
}

function updateEntryPreview() {
  const texts = { ja: $("entry-ja").value, en: $("entry-en").value };
  for (const code of LANGS) {
    const other = otherLang(code);
    const shown = texts[code].trim() ? texts[code] : texts[other];
    const note = !shown.trim() ? t("entryDialog.noDescription") : !texts[code].trim() ? t("entryDialog.showingOther", { other: t(`lang.${other}`) }) : null;
    $(`entry-${code}-preview`).replaceChildren(
      el("span", { class: "lang" }, t("entryDialog.sitePreview", { lang: t(`lang.${code}`) })),
      ...(note ? [el("p", { class: "muted" }, note)] : []),
      ...(shown.trim() ? [bookText(shown)] : []));
  }
  const link = $("entry-link").value.trim();
  const error = link && !validLink(link) ? t("entryDialog.linkInvalid") : "";
  $("entry-link-error").textContent = error;
  $("entry-link-error").hidden = !error;
  $("entry-link").setAttribute("aria-invalid", String(Boolean(error)));
}

// Also the server's rule (src/utils/sidebar.js).
function validLink(link) {
  try {
    const url = new URL(link);
    return (url.protocol === "https:" || url.protocol === "http:") && !/\s/.test(link);
  } catch {
    return false;
  }
}

function renderEntryTitle() {
  $("entry-title").textContent = editing ? t("entryDialog.editTitle", { id: editing.id }) : t("entryDialog.addTitle");
  // Moving the current edition: saved together with this dialog.
  $("entry-move-hint").hidden = !entryMove || entryMove.gone;
  $("entry-move-hint").textContent = entryMove
    ? t(
        entryMove.stale
          ? "entryDialog.moveSavedReloadHint"
          : entryMove.saved
            ? "entryDialog.moveSavedHint"
            : entryMove.unsure
              ? "entryDialog.moveUnsureHint"
              : "entryDialog.moveHint",
        { name: inLang(entryMove.body.edition, lang).text })
    : "";
}

// error: an ApiError or a { code } of the client's own checks; null hides it.
let entryError = null;
function showEntryError(error) {
  entryError = error;
  $("entry-error").textContent = error ? errorText(error) : "";
  $("entry-error").hidden = !error;
}

// Bumped each time a dialog opens: a submission answers only the session it
// was sent from, not a dialog reopened meanwhile.
let entrySession = 0;
let editionSession = 0;

// A move that failed may still have been saved (a dropped connection, an
// error after the save): an edition of sidebar added since the move began,
// with its link, label and title as the server saves them (spaces, the
// full-width one too, made one), is it, so a retry doesn't add it twice.
function movedEdition(move, sidebar) {
  const book = sidebar.entries.find((e) => e.id === move.body.entryId);
  const same = (saved, sent) => LANGS.every((code) => saved[code] === sent[code].replace(/\s+/g, " ").trim());
  return (book?.previousEditions ?? []).find(
    (e) => !move.before.includes(e.id) && e.link === move.body.link && same(e.edition, move.body.edition) && same(e.title, move.body.title));
}

// move: the book's current edition, held back by the move dialog to be saved
// along with this one ({ body, image, imageName, before: the ids of the
// editions it had then, version: the draft version the move dialog was
// opened at, sent: sent at least once, saved: the edition once saved, unsure:
// sent, but whether it was saved couldn't be checked, stale: saved, but this
// dialog can't save the book any more, gone: the book was removed since, its
// previous editions with it }).
function openEntry(entry = null, move = null) {
  entrySession++;
  editing = entry;
  entryMove = move;
  // After the edits already queued: the entry shown includes them. A move
  // was read when its own dialog opened: an edit since then (another tab's)
  // stops both.
  editingVersion = move?.version ?? edits.then(() => state.version);
  entryImage = null;
  if (!submitting) $("entry-submit").disabled = false;
  $("entry-cancel").disabled = false;
  renderEntryTitle();
  $("entry-link").value = entry?.link ?? "";
  $("entry-ja").value = entry?.description.ja ?? "";
  $("entry-en").value = entry?.description.en ?? "";
  showEntryError(null);
  showDialogImage("entry", entry ? `/thumb/sidebar/${entry.id}?v=${entry.thumbKey}` : null);
  updateEntryPreview();
  showModal($("entry-dialog"));
}

let submitting = false;
let savingMove = null; // a move being saved: its dialog can't be closed meanwhile
async function submitEntry(event) {
  event.preventDefault();
  if (submitting) return;
  const link = $("entry-link").value.trim();
  const fail = (error) => showEntryError(error);
  showEntryError(null);
  // The field's own message already says what is wrong.
  if (link && !validLink(link)) return $("entry-link").focus();
  if (!editing && !entryImage) {
    $("entry-drop").focus();
    return fail({ code: "entry-needs-image" });
  }
  // A new edition has its own cover: saving the book unchanged would only
  // repeat the edition just moved.
  const move = entryMove;
  if (move && !move.saved && !entryImage) {
    $("entry-drop").focus();
    return fail({ code: "move-needs-cover" });
  }
  // Everything is read before waiting for queued edits: the dialog may be
  // closed and reopened on another entry meanwhile.
  submitting = true;
  $("entry-submit").disabled = true;
  // "Cancel saves neither" holds until saving starts: from then on the
  // dialog stays open, to show how it went.
  if (move) {
    savingMove = move;
    $("entry-cancel").disabled = true;
  }
  const entry = { id: editing?.id, link, description: { ja: $("entry-ja").value, en: $("entry-en").value } };
  const image = entryImage;
  const isEdit = Boolean(editing);
  const session = entrySession;
  const current = () => session === entrySession && $("entry-dialog").open;
  try {
    entry.version = await editingVersion;
    // One queued call: no other edit of this tab comes between the two.
    const data = await queue(async () => {
      if (move && !move.saved && move.sent) {
        // A try after one whose move got no answer: the draft as it is now
        // (not as last shown) has the move if it was saved, and then only the
        // book is left to save.
        const now = await api("GET", "/api/state");
        if (!now.sidebar) throw new ApiError({ code: now.errorCode, params: now.errorParams, error: now.error }, "request-failed");
        move.saved = movedEdition(move, now.sidebar) ?? null;
        if (move.saved && now.version === entry.version + 1) entry.version = now.version;
        if (move.saved && session === entrySession) editingVersion = Promise.resolve(entry.version);
      }
      if (move && !move.saved) {
        // Checked by the server against the draft version the move dialog was
        // opened at: an edit since then (another tab's, or this same move
        // saved by a try whose answer is still on its way) stops both before
        // either is saved.
        const form = new FormData();
        form.append("edition", JSON.stringify({ ...move.body, version: entry.version, checkVersion: true }));
        form.append("image", move.image, move.imageName);
        move.sent = true;
        const moved = await api("POST", "/api/sidebar/edition", form);
        move.saved = moved.saved;
        noteVersion(moved.version);
        // The book is based on the draft right after the move, unless another
        // tab edited in between: then its own check stops it.
        if (moved.version === entry.version + 1) entry.version = moved.version;
        if (session === entrySession) editingVersion = Promise.resolve(entry.version);
      }
      const form = new FormData();
      form.append("entry", JSON.stringify(entry));
      if (image) form.append("image", image, image.name);
      return api("POST", "/api/sidebar/entry", form);
    });
    if (current()) $("entry-dialog").close();
    toast(() =>
      move
        ? t("toast.editionMoved", { name: inLang(move.saved.edition, lang).text, id: data.saved.id })
        : t(isEdit ? "toast.entryUpdated" : "toast.entryAdded", { id: data.saved.id }));
    await refresh();
  } catch (error) {
    // Moved before the error: the error is the book's.
    const bookFailed = Boolean(move?.saved);
    // The move may have gone through: the hint then says so, and the next
    // try saves only the book. (That try checks the draft again itself: this
    // request fails too while the connection is down.)
    let repeat = false;
    if (move && move.sent && !move.saved) {
      await edits;
      const now = await api("GET", "/api/state").catch(() => null);
      if (now?.sidebar) move.saved = movedEdition(move, now.sidebar) ?? null;
      // Not known, and then not "cancel saves neither": no answer came from the
      // server (a move it is still receiving may yet be saved, even though
      // the draft doesn't have it now), or the draft can't be read. Settled
      // when the move is found, or when the server refused it as based on an
      // older draft (then any earlier copy is refused too).
      if (move.saved) move.unsure = false;
      else if (["network", "request-failed"].includes(error.code) || !now?.sidebar) move.unsure = true;
      else if (error.code === "draft-changed") move.unsure = false;
      // Saved, though its answer was lost: the book is based on the draft
      // right after it. Anything more since (another tab, a restarted
      // server) and this dialog can't save the book.
      if (move.saved && now.version !== entry.version + 1) move.stale = true;
      else if (move.saved && session === entrySession) editingVersion = Promise.resolve(now.version);
      // A repeat of a move already saved, refused as such: the hint says so.
      repeat = Boolean(move.saved) && !move.stale && error.code === "draft-changed";
    }
    // Moved, but the draft changed since (another tab, or this book's own
    // save whose answer was lost): this dialog can't save the book any more,
    // so the hint says to reload and check instead of to try again, and says
    // it alone (the error would guess at another tab).
    if (bookFailed && error.code === "draft-changed") move.stale = true;
    const quiet = repeat || (bookFailed && move.stale && error.code === "draft-changed");
    // The book is gone, and its previous editions with it: only the error
    // (reload the page) is left to say.
    if (move?.saved && error.code === "entry-gone") move.stale = move.gone = true;
    if (move && current()) renderEntryTitle();
    if (move) refresh();
    if (current()) fail(quiet ? null : error);
    else toast(() => errorText(error), true);
  } finally {
    submitting = false;
    // A stale move's dialog can't save the book: the hint says to reload.
    $("entry-submit").disabled = Boolean(move?.stale) && session === entrySession;
    if (move) {
      savingMove = null;
      $("entry-cancel").disabled = false;
    }
  }
}

$("add-entry").addEventListener("click", () => openEntry());
$("entry-form").addEventListener("submit", submitEntry);
$("entry-cancel").addEventListener("click", () => $("entry-dialog").close());
$("entry-dialog").addEventListener("cancel", (event) => {
  if (savingMove && savingMove === entryMove) event.preventDefault();
});
// A second Escape closes a dialog without a cancelable "cancel" (Chrome):
// stopped before it asks. On the document: the disabled save button has
// let go of the focus.
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && savingMove && savingMove === entryMove) event.preventDefault();
});
$("entry-picker").addEventListener("change", (e) => {
  setEntryImage(e.target.files[0]);
  e.target.value = "";
});
for (const id of ["entry-ja", "entry-en", "entry-link"]) $(id).addEventListener("input", updateEntryPreview);
for (const code of LANGS) $(`entry-${code}`).placeholder = DESCRIPTION_EXAMPLE[code];
// A heading is based on the version it was focused at (after this tab's
// queued edits): a refresh while typing keeps the typed text on screen, and
// must not let it overwrite another tab's newer heading.
let headingVersion;
for (const code of LANGS) {
  $(`heading-${code}`).addEventListener("focus", () => (headingVersion = edits.then(() => state.version)));
  $(`heading-${code}`).addEventListener("change", () => saveSidebar({ heading: headingInputs(), order: sidebarOrder() }, undefined, headingVersion));
}

// ---- Previous editions -----------------------------------------------------

// The site's label above an edition's title (sidebar.previousEdition in
// src/i18n/), shown in the dialog's preview.
const SITE_EDITION_LABEL = { ja: "過去バージョン（{edition}）", en: "Previous edition ({edition})" };

const editionThumb = (entry, edition) => `/thumb/edition/${entry.id}/${edition.id}?v=${edition.thumbKey}`;

// A { ja, en } text in one language, the other one when it is empty (the
// site's rule). borrowed: it came from the other language.
function inLang(texts, code) {
  const own = texts[code].trim();
  return { text: own || texts[otherLang(code)].trim(), borrowed: !own };
}

// A previous edition as the site draws it.
function editionRow(src, label, title) {
  return el("div", { class: "edition-row" },
    src ? el("img", { class: "edition-cover", src, alt: "" }) : el("span", { class: "edition-cover" }),
    el("span", { class: "edition-text" }, el("span", { class: "edition-label" }, label), el("span", { class: "edition-name" }, title)),
    el("span", { "aria-hidden": "true" }, "↗"));
}

function editionItem(entry, edition, index) {
  const order = entry.previousEditions.map((e) => e.id);
  const key = `edition:${entry.id}/${edition.id}`;
  const name = inLang(edition.edition, lang).text;
  const moveTo = (to, k) => () => saveEditionOrder(entry.id, move(order, edition.id, to), `${key}:${k}`);
  return el("li", { class: "edition" },
    el("img", { class: "edition-thumb", src: editionThumb(entry, edition), alt: "", draggable: "false" }),
    el("div", { class: "edition-info" },
      LANGS.map((code) => {
        const label = inLang(edition.edition, code);
        const title = inLang(edition.title, code);
        return el("div", {},
          el("span", { class: "lang" }, t(`lang.${code}`)), " ",
          el("span", { class: `edition-label${label.borrowed ? " muted" : ""}` }, label.text), " ",
          el("span", { class: title.borrowed ? "muted" : undefined }, title.text));
      }),
      el("a", { href: edition.link, target: "_blank", rel: "noopener noreferrer" }, edition.link)),
    el("div", { class: "edition-controls" },
      controlButton("↑", t("edition.moveUp", { name }), moveTo(index - 1, "up"), index === 0 || busy(), `${key}:up`),
      controlButton("↓", t("edition.moveDown", { name }), moveTo(index + 1, "down"), index === order.length - 1 || busy(), `${key}:down`),
      el("button", { type: "button", "aria-label": t("edition.edit", { name }), onclick: () => openEdition(entry, edition), disabled: busy() }, t("entry.edit")),
      el("button", { type: "button", class: "danger", "aria-label": t("edition.remove", { name }), onclick: () => removeEdition(entry, edition), disabled: busy() }, t("entry.remove"))));
}

function editionsBlock(entry) {
  const editions = entry.previousEditions ?? [];
  return el("div", { class: "editions" },
    el("div", { class: "editions-head" },
      el("strong", {}, t("edition.heading")),
      el("span", { class: "muted" }, t("edition.hint")),
      el("button", { type: "button", "aria-label": t("edition.moveCurrentNamed", { id: entry.id }), onclick: () => openMoveToEditions(entry), disabled: busy() }, t("edition.moveCurrent")),
      el("button", { type: "button", "aria-label": t("edition.addNamed", { id: entry.id }), onclick: () => openEdition(entry), disabled: busy() }, t("edition.add"))),
    editions.length ? el("ol", { class: "edition-list" }, editions.map((edition, i) => editionItem(entry, edition, i))) : null);
}

async function saveEditionOrder(entryId, order, focus) {
  pendingFocus = focus;
  // Optimistic: show the new order at once, the server confirms it.
  const entry = state.sidebar.entries.find((e) => e.id === entryId);
  const byId = new Map(entry.previousEditions.map((edition) => [edition.id, edition]));
  entry.previousEditions = order.map((id) => byId.get(id));
  render();
  await act(edit("PUT", "/api/sidebar/editions", { entryId, order }));
}

async function removeEdition(entry, edition) {
  const name = inLang(edition.edition, lang).text;
  if (!confirm(t("edition.confirmRemove", { name, title: inLang(edition.title, lang).text, id: entry.id }))) return;
  await act(edit("POST", "/api/sidebar/edition/remove", { entryId: entry.id, id: edition.id }), () => t("toast.removed", { name }));
}

// The add / edit dialog. editionTarget: { entry, edition (null: a new one) }.
let editionTarget = null;
let editionVersion = null; // the draft version the edited edition was read at
let editionImage = null; // a newly chosen File, if any
let editionSubmitted = false; // after a first submit, an empty link is an error too

function setEditionImage(file) {
  if (!isImage(file)) return toast(() => t("toast.chooseImage"), true);
  editionImage = file;
  // A cover answers a submit that asked for one, or a failed cover copy.
  if (["edition-needs-image", "cover-copy-failed"].includes(editionError?.code)) showEditionError(null);
  showDialogImage("edition", URL.createObjectURL(file));
  updateEditionPreview();
}

const editionTexts = () => ({
  edition: { ja: $("edition-label-ja").value, en: $("edition-label-en").value },
  title: { ja: $("edition-title-ja").value, en: $("edition-title-en").value },
});

function updateEditionPreview() {
  const { edition, title } = editionTexts();
  const img = $("edition-image-preview");
  for (const code of LANGS) {
    const label = inLang(edition, code);
    const name = inLang(title, code);
    const borrowed = (label.borrowed && label.text) || (name.borrowed && name.text);
    $(`edition-${code}-preview`).replaceChildren(
      el("span", { class: "lang" }, t("entryDialog.sitePreview", { lang: t(`lang.${code}`) })),
      ...(borrowed ? [el("p", { class: "muted" }, t("editionDialog.showingOther", { other: t(`lang.${otherLang(code)}`) }))] : []),
      editionRow(img.hidden ? null : img.src, SITE_EDITION_LABEL[code].replace("{edition}", () => label.text), name.text));
  }
  const link = $("edition-link").value.trim();
  const error = link ? (validLink(link) ? "" : t("entryDialog.linkInvalid")) : editionSubmitted ? t("editionDialog.linkRequired") : "";
  $("edition-link-error").textContent = error;
  $("edition-link-error").hidden = !error;
  $("edition-link").setAttribute("aria-invalid", String(Boolean(error)));
}

function renderEditionHeading() {
  if (!editionTarget) return;
  const { entry, edition, moving } = editionTarget;
  $("edition-heading").textContent = edition
    ? t("editionDialog.editTitle", { name: inLang(edition.edition, lang).text, id: entry.id })
    : t(moving ? "editionDialog.moveTitle" : "editionDialog.addTitle", { id: entry.id });
  $("edition-move-hint").hidden = !moving;
  // Moving saves nothing yet: the book's dialog comes next.
  $("edition-submit").textContent = t(moving ? "editionDialog.next" : "entryDialog.submit");
}

let editionError = null;
function showEditionError(error) {
  editionError = error;
  $("edition-error").textContent = error ? errorText(error) : "";
  $("edition-error").hidden = !error;
}

function openEdition(entry, edition = null) {
  editionSession++;
  editionTarget = { entry, edition };
  editionVersion = edits.then(() => state.version);
  editionImage = null;
  editionSubmitted = false;
  renderEditionHeading();
  $("edition-link").value = edition?.link ?? "";
  for (const code of LANGS) {
    $(`edition-label-${code}`).value = edition?.edition[code] ?? "";
    $(`edition-title-${code}`).value = edition?.title[code] ?? "";
  }
  showEditionError(null);
  showDialogImage("edition", edition ? editionThumb(entry, edition) : null);
  updateEditionPreview();
  showModal($("edition-dialog"));
}

// ---- Moving the current edition to the previous editions --------------------
// When a new edition of a book comes out, the book's current cover, link and
// title become a previous edition, then the book itself gets the new ones.

// The edition label for a year, as the site's own previous editions read.
const EDITION_YEAR_LABEL = { ja: "{year}年版", en: "{year} edition" };

// The book's title in its description: the paragraph in bold (how the
// sidebar writes it, maybe as two bold parts), else the first one with some
// bold, else the first plain paragraph after the introduction. Lists (the
// shop links) are never the title.
function titleFromDescription(markdown) {
  const paragraphs = markdown
    .split(/\n\s*\n/)
    .map((p) => p.split("\n").filter((line) => !/^\s*([-*+]|\d+[.)])\s/.test(line)).join("\n").trim())
    .filter(Boolean);
  const title =
    paragraphs.find((p) => /^\*\*.*\*\*$/s.test(p)) ?? paragraphs.find((p) => p.includes("**")) ?? paragraphs.slice(1)[0] ?? "";
  return title
    .replace(/\*\*/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\[\s*([^]*?)\s*\]$/, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

// The edition's year, from the book's links: a publisher's book page
// (gihyo.jp/book/2026/…) first, else the first link with a year in its path.
// None: no label.
function editionYear(entry) {
  const text = [entry.link ?? "", entry.description.ja, entry.description.en].join("\n");
  // Only the links' paths: a year in a query or fragment says nothing.
  const pathOf = (url) => {
    try {
      return new URL(url).pathname;
    } catch {
      return "";
    }
  };
  const paths = (text.match(/https?:\/\/[^\s)<>]+/g) ?? []).map(pathOf);
  const find = (pattern) => paths.map((p) => pattern.exec(p)?.[1]).find(Boolean);
  return find(/\/book\/((?:19|20)\d{2})(?:\/|$)/) ?? find(/\/((?:19|20)\d{2})(?:\/|$)/) ?? "";
}

async function openMoveToEditions(entry) {
  const year = editionYear(entry);
  // Moved already (the book itself not updated yet): asked first, so a second
  // click doesn't silently add the same edition twice.
  const titles = { ja: titleFromDescription(entry.description.ja), en: titleFromDescription(entry.description.en) };
  const sameYear = (e) => Boolean(year) && LANGS.some((code) => e.edition[code].trim() === EDITION_YEAR_LABEL[code].replace("{year}", year));
  // Either guess against either saved title: a guess in one language is
  // saved in the other when its own is empty.
  const sameTitle = (e) => LANGS.some((code) => LANGS.some((guess) => Boolean(titles[guess]) && e.title[code].trim() === titles[guess]));
  const moved = (entry.previousEditions ?? []).find((e) => (entry.link && e.link === entry.link) || sameYear(e) || sameTitle(e));
  if (moved && !confirm(t("edition.confirmMoveAgain", { id: entry.id, name: inLang(moved.edition, lang).text }))) return;
  openEdition(entry);
  editionTarget.moving = true;
  renderEditionHeading();
  $("edition-link").value = entry.link ?? "";
  for (const code of LANGS) $(`edition-label-${code}`).value = year ? EDITION_YEAR_LABEL[code].replace("{year}", year) : "";
  $("edition-title-ja").value = titles.ja || titles.en;
  // An English title that only repeats the Japanese one stays empty: the
  // English site shows the Japanese title then (the dialog's own advice).
  $("edition-title-en").value = titles.en && titles.en !== $("edition-title-ja").value ? titles.en : "";
  updateEditionPreview();
  // The current cover, at full size, as if it had been chosen in the dialog.
  const session = editionSession;
  const current = () => session === editionSession && $("edition-dialog").open;
  try {
    const response = await fetch(`/image/sidebar/${entry.id}?v=${encodeURIComponent(entry.image)}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    const file = new File([blob], entry.image.split("/").pop(), { type: blob.type });
    // A cover chosen meanwhile wins.
    if (current() && !editionImage) {
      editionTarget.copiedCover = file;
      setEditionImage(file);
    }
  } catch {
    if (current() && !editionImage) showEditionError({ code: "cover-copy-failed" });
  }
}

let submittingEdition = false;
async function submitEdition(event) {
  event.preventDefault();
  if (submittingEdition) return;
  const { entry, edition: editing, moving, copiedCover } = editionTarget;
  const { edition: label, title } = editionTexts();
  const link = $("edition-link").value.trim();
  editionSubmitted = true;
  showEditionError(null);
  updateEditionPreview();
  // The same checks as the server, in the order of the form.
  if (!editing && !editionImage) {
    $("edition-drop").focus();
    return showEditionError({ code: "edition-needs-image" });
  }
  if (!label.ja.trim() && !label.en.trim()) {
    $("edition-label-ja").focus();
    return showEditionError({ code: "edition-needs-label" });
  }
  if (!title.ja.trim() && !title.en.trim()) {
    $("edition-title-ja").focus();
    return showEditionError({ code: "edition-needs-title" });
  }
  // The field's own message already says what is wrong.
  if (!link || !validLink(link)) return $("edition-link").focus();
  const body = { entryId: entry.id, id: editing?.id, link, title, edition: label };
  const image = editionImage;
  // The edition's id comes from its cover's file name: the copied cover is
  // named after the book and the year in the label as saved (the server
  // detects the format and sets the extension).
  const year = /(\d{4})/.exec(`${label.ja} ${label.en}`)?.[1];
  const imageName = image === copiedCover ? `${entry.id}-${year || "previous"}.${image.name.split(".").pop()}` : image?.name;
  // Moving the current edition: nothing is saved yet. The book's dialog
  // comes next and saves both, so cancelling either one changes nothing.
  if (moving) {
    $("edition-dialog").close();
    const book = state.sidebar.entries.find((e) => e.id === entry.id) ?? entry;
    openEntry(book, { body, image, imageName, before: (book.previousEditions ?? []).map((e) => e.id), version: editionVersion, sent: false, saved: null, unsure: false, stale: false, gone: false });
    return;
  }
  // Everything is read before waiting for queued edits (see submitEntry).
  submittingEdition = true;
  $("edition-submit").disabled = true;
  const session = editionSession;
  const current = () => session === editionSession && $("edition-dialog").open;
  try {
    body.version = await editionVersion;
    const form = new FormData();
    form.append("edition", JSON.stringify(body));
    if (image) form.append("image", image, imageName);
    const data = await queue(() => api("POST", "/api/sidebar/edition", form));
    if (current()) $("edition-dialog").close();
    const name = inLang(data.saved.edition, lang).text;
    toast(() => t(editing ? "toast.editionUpdated" : "toast.editionAdded", { name, id: entry.id }));
    await refresh();
  } catch (error) {
    if (current()) showEditionError(error);
    else toast(() => errorText(error), true);
  } finally {
    submittingEdition = false;
    $("edition-submit").disabled = false;
  }
}

$("edition-form").addEventListener("submit", submitEdition);
$("edition-cancel").addEventListener("click", () => $("edition-dialog").close());
$("edition-picker").addEventListener("change", (e) => {
  setEditionImage(e.target.files[0]);
  e.target.value = "";
});
for (const id of ["edition-label-ja", "edition-label-en", "edition-title-ja", "edition-title-en", "edition-link"]) $(id).addEventListener("input", updateEditionPreview);

// The image areas are labels around a hidden file input: Enter or Space
// opens it for keyboard users, as a click does.
for (const prefix of ["entry", "edition"]) {
  $(`${prefix}-drop`).addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    $(`${prefix}-picker`).click();
  });
}

// ---- Actions ---------------------------------------------------------------

async function remove(file) {
  if (!confirm(t("confirm.removeUpload", { file }))) return;
  await act(edit("POST", "/api/remove", { file }), () => t("toast.removed", { name: file }));
}

async function preview() {
  if (state.preview && !state.preview.stale) return window.open(previewUrl(), "isuzu-preview");
  // Opened in the click so pop-up blockers allow it, pointed at the preview
  // once the build has started: it shows a "building" page until it is done.
  const tab = window.open("", "isuzu-preview");
  const started = await act(api("POST", "/api/preview"));
  if (started && tab) tab.location = previewUrl();
  else tab?.close();
}

function save() {
  $("save-message").value = state.draft.message;
  // A reopened dialog keeps its last returnValue, and Esc doesn't reset it
  // everywhere (Firefox): without this, Esc could save.
  $("save-dialog").returnValue = "";
  showModal($("save-dialog"));
}

$("save-dialog").addEventListener("close", () => {
  if ($("save-dialog").returnValue !== "save") return;
  act(api("POST", "/api/save", { message: $("save-message").value }));
});

function deploy() {
  renderDeploy();
  $("deploy-confirm").disabled = state.draft.dirty;
  $("deploy-dialog").returnValue = ""; // see save()
  showModal($("deploy-dialog"));
}

// What the dialog shows is fixed when it opens (the state may refresh behind
// it); a language switch only redraws the same content.
let deployShown = null;
function renderDeploy(again = false) {
  if (!again) deployShown = { dirty: state.draft.dirty, commits: state.history.notDeployed, command: state.deployCommand };
  const { dirty, commits, command } = deployShown;
  $("deploy-body").replaceChildren(
    ...(dirty ? [el("p", { class: "banner error" }, t("deployDialog.unsaved"))] : []),
    commits.length
      ? el("div", {}, el("p", {}, t("deployDialog.commits")), el("ul", {}, commits.map((c) => el("li", {}, `${short(c.sha)} ${c.subject}`))))
      : el("p", {}, t("deployDialog.nothingNew")),
    el("p", { class: "muted" }, ...rich("deployDialog.steps", { command }))
  );
}

$("deploy-dialog").addEventListener("close", () => {
  if ($("deploy-dialog").returnValue === "deploy") act(api("POST", "/api/deploy"));
});

// Takes in what was merged on main (never pushes), then rebuilds the preview.
function update() {
  // An edit still on its way (a heading committed by this click's blur, or by
  // this one where a tap doesn't move the focus) would be refused once the
  // workspace moves: let it land and show as unsaved first.
  document.activeElement?.blur();
  if (pendingEdits > 0 || state.draft.dirty) return toast(() => t("status.updateNeedsSave"), true);
  act(api("POST", "/api/update"));
}

// Fetches main now; a "state" event brings the result.
function checkMain() {
  if (state?.mainCheck) state.mainCheck.checking = true;
  renderStatus();
  api("POST", "/api/main/check").catch((error) => toast(() => errorText(error), true)).finally(refresh);
}

function discard() {
  if (!confirm(t("confirm.discard"))) return;
  act(edit("POST", "/api/discard", {}), () => t("toast.discarded"));
}

// ---- Language --------------------------------------------------------------

// A modal dialog makes the rest of the page inert: the 日本語 / EN toggle
// goes along into it (last, so the dialog still focuses its own first
// field), and back to the header when it closes.
const langToggle = document.querySelector(".lang-toggle");
function showModal(dialog) {
  dialog.append(langToggle);
  dialog.showModal();
}
for (const dialog of document.querySelectorAll("dialog")) {
  // Unless the next dialog has it already: "close" fires after the edition
  // dialog's 次へ has opened the book's.
  dialog.addEventListener("close", () => {
    if (langToggle.parentElement === dialog) document.querySelector(".top").append(langToggle);
  });
}

// Redraws every text in place: the draft, dialogs and a running job are
// untouched (the log is raw output and stays as it is).
function renderLang() {
  for (const button of document.querySelectorAll("[data-lang]")) {
    button.setAttribute("aria-pressed", String(button.dataset.lang === lang));
  }
  translatePage();
  renderToast();
  renderImageHint("entry");
  renderImageHint("edition");
  if ($("edition-dialog").open) {
    renderEditionHeading();
    updateEditionPreview();
    showEditionError(editionError);
  }
  if ($("entry-dialog").open) {
    renderEntryTitle();
    updateEntryPreview();
    showEntryError(entryError);
  }
  if ($("deploy-dialog").open) renderDeploy(true);
  if (state) render();
  else renderJob();
}

for (const button of document.querySelectorAll("[data-lang]")) button.addEventListener("click", () => setLang(button.dataset.lang));
onLangChange(renderLang);
renderLang();

$("preview").addEventListener("click", preview);
$("save").addEventListener("click", save);
$("deploy").addEventListener("click", deploy);
$("discard").addEventListener("click", discard);
$("picker").addEventListener("change", (e) => {
  upload(e.target.files);
  e.target.value = "";
});
$("job-toggle").addEventListener("click", () => {
  showLog = !showLog;
  renderJob();
  renderLog();
});

// Dropping files anywhere on the page uploads them. Drags that start in the
// page (reordering) never show the drop zone.
let dragDepth = 0;
let internalDrag = false;
const hasFiles = (e) => !internalDrag && [...(e.dataTransfer?.types ?? [])].includes("Files");
window.addEventListener("dragstart", () => (internalDrag = true));
window.addEventListener("dragend", () => {
  internalDrag = false;
  dragDepth = 0;
  $("drop").hidden = true;
});
window.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  $("drop").hidden = busy() || $("entry-dialog").open || $("edition-dialog").open;
});
window.addEventListener("dragleave", (e) => {
  if (hasFiles(e) && --dragDepth <= 0) {
    dragDepth = 0;
    $("drop").hidden = true;
  }
});
window.addEventListener("dragover", (e) => hasFiles(e) && e.preventDefault());
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $("drop").hidden = true;
  if ($("entry-dialog").open) return setEntryImage(e.dataTransfer.files[0]);
  if ($("edition-dialog").open) return setEditionImage(e.dataTransfer.files[0]);
  if (busy()) return toast(() => (state.busy ? errorText({ code: "busy", params: { kind: state.busy }, message: state.busy }) : t("toast.workspaceUnavailable")), true);
  upload(e.dataTransfer.files);
});

// Drag to reorder, with touch: a short press starts a drag so the page still scrolls.
const sortables = [];
function sortable(container, onSort, options = {}) {
  sortables.push(
    window.Sortable.create(container, {
      ...options,
      animation: 150,
      delay: 180,
      delayOnTouchOnly: true,
      touchStartThreshold: 6,
      filter: "button, a, select, label",
      preventOnFilter: false,
      onEnd: (e) => {
        if (e.oldIndex === e.newIndex) return;
        onSort([...container.children].map((node) => node.dataset.id));
      },
    })
  );
}

window.addEventListener("DOMContentLoaded", () => {
  sortable($("gallery"), (gallery) => saveOrder(gallery, state.carousel));
  sortable($("carousel"), (carousel) => saveOrder(state.gallery, carousel));
  // Entries are mostly text and links: drag them by the image.
  sortable($("entries"), (order) => saveSidebar({ order }), { handle: ".entry-handle" });
  refresh();
  events();
  // Each page load asks for a fresh look at main.
  api("POST", "/api/main/check").catch(() => {});
  setInterval(() => state && renderStatus(), 60000); // keep the "… ago" labels fresh
});
