import fs from "node:fs";
import path from "node:path";
import { Blob, Face } from "harfbuzzjs";
import { compiler } from "markdown-to-jsx";
import { isValidElement, type ReactNode } from "react";
import subsetFont from "subset-font";
import type { Plugin } from "vite";

// The home page's fonts, cut down to the characters it shows. A Japanese font
// is about 1 MB per weight, and Fontsource's ready-made slices of it still came
// to over 40 files on the page. Every text of the site is known when it is
// built (the admin's preview and deploy build it too), so each build writes one
// small file per weight to src/assets/fonts/ (which git ignores), and home.css
// with their @font-face rules.
//
// A character the build didn't see (a page translated by the browser, a text
// changed while `yarn start` runs) still gets the right font:
// - Zen Kaku Gothic New: the next family in theme.ts, "… Rest", is all of
//   Fontsource's slices (zen-rest.css). Browsers only fetch the slices they need,
//   but the rules alone are 280 KB, so pages/Home loads them after the page's fonts.
// - Bodoni Moda: the full files in src/assets/css/fonts.css.
const OUT = "src/assets/fonts";
const ZEN = "@fontsource/zen-kaku-gothic-new";
const BODONI = "@fontsource-variable/bodoni-moda/files/bodoni-moda-latin-opsz";
const ZEN_FAMILY = "Zen Kaku Gothic New";
const REST_FAMILY = `${ZEN_FAMILY} Rest`;

const ASCII = String.fromCharCode(...Array.from({ length: 95 }, (_, i) => 32 + i));

/** The text of parsed Markdown: all of it, or only what is bold or a heading. */
function textOf(node: ReactNode, strongOnly: boolean): string {
  if (Array.isArray(node)) return node.map((child) => textOf(child, strongOnly)).join("");
  if (!isValidElement<{ children?: ReactNode }>(node)) return typeof node === "string" && !strongOnly ? node : "";
  const strong = /^(strong|th|h[1-6])$/.test(String(node.type));
  return textOf(node.props.children, strongOnly && !strong);
}

/** The characters of the page's texts, per weight of Zen Kaku Gothic New. */
function zenTexts(root: string) {
  const read = (file: string) => fs.readFileSync(path.join(root, file), "utf-8");
  // The translations and the few texts written in components (日本語, ↗, …),
  // simply as all of the code but its comment lines.
  const code = fs
    .readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf-8" })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => read(path.join("src", file)).replace(/^\s*(\/\/|\/?\*|\{\/\*).*$/gm, ""));
  const about = [read("src/assets/md/about.ja.md"), read("src/assets/md/about.en.md")];
  const sidebar = JSON.parse(read("src/sidebar.json"));
  // Read by the page's own parser, set as in components/molecules/Markdown, so
  // bold text over several lines and underlined headings are found too
  const markdown = [...about, ...sidebar.entries.flatMap((entry) => Object.values<string>(entry.description))].map((text) => compiler(text, { disableParsingRawHTML: true }));
  const editionTitles = sidebar.entries.flatMap((entry) => entry.previousEditions.flatMap((edition) => Object.values<string>(edition.title)));
  // LanguageSwitch and the arrow after an edition's title
  const strong = [...markdown.map((text) => textOf(text, true)), ...editionTitles, "日本語 EN ↗"].join("");
  return { 400: [ASCII, ...code, ...about, JSON.stringify(sidebar), ...markdown.map((text) => textOf(text, false))].join(""), 500: strong, 700: strong };
}

/** Code points in order, without control characters (line breaks are drawn as spaces). */
const codesOf = (text: string) => [...new Set(Array.from(text, (character) => character.codePointAt(0)!))].filter((code) => code >= 0x20).sort((a, b) => a - b);

/** A CSS unicode-range for these code points, and the other way round. */
function rangeOf(codes: number[]) {
  const ranges: number[][] = [];
  for (const code of codes) {
    const last = ranges.at(-1);
    if (last?.[1] === code - 1) last[1] = code;
    else ranges.push([code, code]);
  }
  return ranges.map(([from, to]) => `U+${from.toString(16)}${to > from ? `-${to.toString(16)}` : ""}`).join(",");
}

const codesIn = (range: string) =>
  range.split(",").flatMap((part) => {
    const [from, to = from] = part.trim().replace(/^U\+/i, "").split("-").map((code) => parseInt(code, 16));
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  });

/** Part of a font file, and which of the characters the file really has. */
async function subset(source: string, codes: number[]) {
  const text = String.fromCodePoint(...codes);
  const sfnt = await subsetFont(fs.readFileSync(source), text, { targetFormat: "sfnt" });
  return {
    codes: [...new Face(new Blob(sfnt)).collectUnicodes()].sort((a, b) => a - b),
    woff2: await subsetFont(sfnt, text, { targetFormat: "woff2" }),
  };
}

const fontFace = (family: string, style: string, weight: string, url: string, range: string) =>
  `@font-face{font-family:"${family}";font-style:${style};font-display:swap;font-weight:${weight};src:url("${url}") format("woff2");unicode-range:${range}}\n`;

/** Fontsource's slices of one weight: its CSS lists a .woff2 (and a .woff no browser needs) and a unicode-range for each. */
function slicesOf(modules: string, weight: string) {
  const css = fs.readFileSync(path.join(modules, ZEN, `${weight}.css`), "utf-8");
  const slices = [...css.matchAll(/url\(\.\/files\/([^)]+\.woff2)\)[^}]*unicode-range:\s*([^;]+);/g)].map(([, file, range]) => ({ url: `${ZEN}/files/${file}`, range }));
  // Fails loudly if a Fontsource update writes its CSS differently
  if (!slices.length || slices.length !== css.match(/@font-face/g)?.length) throw new Error(`homeFonts: can't read the slices in Fontsource's ${weight}.css`);
  return slices;
}

async function writeHomeFonts(root: string) {
  const modules = path.join(root, "node_modules");
  const out = path.join(root, OUT);
  fs.mkdirSync(out, { recursive: true });
  // The folder ignores itself, so that it never counts as an unsaved change in
  // the admin, not even once this plugin is gone again
  fs.writeFileSync(path.join(out, ".gitignore"), "*\n");
  let home = "";
  let rest = "";
  const add = (name: string, woff2: Uint8Array) => {
    fs.writeFileSync(path.join(out, name), woff2);
    return `./${name}`;
  };

  for (const [weight, text] of Object.entries(zenTexts(root))) {
    const wanted = codesOf(text);
    const slices = slicesOf(modules, weight);
    const main = await subset(path.join(modules, ZEN, `files/zen-kaku-gothic-new-japanese-${weight}-normal.woff2`), wanted);
    const url = add(`zen-${weight}.woff2`, main.woff2);
    home += fontFace(ZEN_FAMILY, "normal", weight, url, rangeOf(main.codes));
    // Some symbols (※ → ① ★) are only in the slices
    const missing = wanted.filter((code) => !main.codes.includes(code));
    for (const [i, slice] of slices.entries()) {
      let range = codesIn(slice.range);
      const claimed = range.filter((code) => missing.includes(code));
      if (claimed.length) {
        const part = await subset(path.join(modules, slice.url), claimed);
        if (part.codes.length) home += fontFace(ZEN_FAMILY, "normal", weight, add(`zen-${weight}-${i}.woff2`, part.woff2), rangeOf(part.codes));
        // A few (↗ ～) are in the slice's unicode-range but not in its file, and
        // come from the visitor's own fonts, as they always did. Every visit
        // would download the slice in vain, so its range must not name them.
        range = range.filter((code) => !claimed.includes(code) || part.codes.includes(code));
      }
      rest += fontFace(REST_FAMILY, "normal", weight, slice.url, rangeOf(range));
    }
  }

  // The wordmark (500) and the profile name (400), then the section headings
  // and the book numbers. The files stay variable, see fonts.css.
  const normal = await subset(path.join(modules, `${BODONI}-normal.woff2`), codesOf("isuZu "));
  home += fontFace("Bodoni Moda", "normal", "400 500", add("bodoni-normal.woff2", normal.woff2), rangeOf(normal.codes));
  const italic = await subset(path.join(modules, `${BODONI}-italic.woff2`), codesOf("Works Profile Books 0123456789"));
  home += fontFace("Bodoni Moda", "italic", "400", add("bodoni-italic.woff2", italic.woff2), rangeOf(italic.codes));

  fs.writeFileSync(path.join(out, "home.css"), home);
  fs.writeFileSync(path.join(out, "zen-rest.css"), rest);
}

export default function homeFonts(): Plugin {
  let root = "";
  return {
    name: "home-fonts",
    configResolved(config) {
      root = config.root;
    },
    // Before index.html and index.tsx, which name the files, are read
    buildStart: () => writeHomeFonts(root),
  };
}
