import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

// The site's Vite plugin that cuts the home page's fonts down to its texts
// (scripts/homeFonts.mts), on a copy of them. It needs the site's own packages.
const site = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "isuzu-fonts-test-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const skip =
  (!process.features.typescript && "this Node can't import TypeScript") ||
  (!fs.existsSync(path.join(site, "node_modules/subset-font")) && "the site's packages aren't installed");

const hasCode = (range, code) =>
  range.split(",").some((part) => {
    const [from, to = from] = part.trim().slice(2).split("-").map((hex) => parseInt(hex, 16));
    return from <= code && code <= to;
  });

test("the page's own font files have every character edited in, so a visit downloads no slices", { skip }, async () => {
  fs.cpSync(path.join(site, "src"), path.join(root, "src"), { recursive: true });
  fs.symlinkSync(path.join(site, "node_modules"), path.join(root, "node_modules"));
  const sidebar = JSON.parse(fs.readFileSync(path.join(root, "src/sidebar.json"), "utf-8"));
  // Bold over several lines, and a heading that is underlined
  const strong = ["限定【鬱金香】※ ～", "菫色の二行目", "三行目", "桔梗の見出し"];
  sidebar.entries[0].description = { ja: `薔薇 é ① ★ ↗ ～\n\n**${strong.slice(0, 3).join("\n")}**\n\n${strong[3]}\n---\n`, en: "" };
  fs.writeFileSync(path.join(root, "src/sidebar.json"), JSON.stringify(sidebar));

  const { default: homeFonts } = await import("../../scripts/homeFonts.mts");
  const plugin = homeFonts();
  plugin.configResolved({ root });
  await plugin.buildStart();

  const css = (file) => fs.readFileSync(path.join(root, file), "utf-8");
  const names = (sheet, family, weight, character) =>
    [...sheet.matchAll(/@font-face\s*{([^}]+)}/g)].some(
      ([, face]) =>
        new RegExp(`font-family:\\s*["']${family}["']`).test(face) &&
        new RegExp(`font-weight:\\s*${weight};`).test(face) &&
        hasCode(/unicode-range:\s*([^;]+)/.exec(face)[1], character.codePointAt(0)),
    );
  const home = css("src/assets/fonts/home.css");
  const rest = css("src/assets/fonts/zen-rest.css");
  const own = (weight, character) => names(home, "Zen Kaku Gothic New", weight, character);
  const slices = (weight, character) => names(rest, "Zen Kaku Gothic New Rest", weight, character);

  const regular = JSON.stringify(sidebar) + css("src/assets/md/about.ja.md") + css("src/i18n/ja.ts") + css("src/i18n/en.ts");
  const strongText = `${strong.join("")}日本語EN`;
  for (const [weight, text] of [["400", regular], ["500", strongText], ["700", strongText]]) {
    // Line breaks are drawn as spaces
    for (const character of new Set(text.replace(/\s/g, " "))) {
      assert.ok(own(weight, character) || !slices(weight, character), `"${character}" (${weight}) would download a slice on every visit`);
    }
  }
  for (const character of "鬱※菫桔") assert.ok(own("700", character), character);
  // Fontsource's slices name ↗ and ～, but no file has them
  for (const [weight, character] of [["400", "↗"], ["700", "～"]]) {
    assert.ok(names(css(`node_modules/@fontsource/zen-kaku-gothic-new/${weight}.css`), "Zen Kaku Gothic New", weight, character), character);
    assert.ok(!own(weight, character), character);
  }
  // Characters no text has are left to the slices
  assert.ok(!own("400", "麒") && slices("400", "麒"));
});
