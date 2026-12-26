# Simple page to showcase isuZu's work

Can be viewed at [https://isuzu.work](https://isuzu.work)

## Requirements

Node.js 20.19+, 22.13+ or 24+ (the range Vite 8 and ESLint 10 support) and Yarn 1.

## Available Scripts

### Previous book editions

Older editions of a book in the 著書 / My Books box are listed under it, each with a
small cover, a localized edition label, its title and a retailer link. They are part of
the book's entry in `src/sidebar-content.json` (`previousEditions`) and are managed in
the admin console (see `admin/README.md`).

`public/isuzubook-2018.jpg` is the actual 2018 cover supplied through
https://amzn.asia/d/01wjbUCD (Amazon ASIN B07D55TSL4), not the revised edition.
Titles remain in their original Japanese in both languages.

In the project directory, you can run:

### `yarn build-images`

This reads the images inside the `/public` folder to create the json who are used to create the pages.

`public/gallery` -> Main page gallery images

`public/carousel` -> Main page hero carousel images

`src/image-order.json` -> Gallery order and carousel slides (optional)

`src/sidebar-content.json` -> The home sidebar's 著書 / My Books box (entries in `public/sidebar/`)

These are normally edited with the admin console, see [`admin/README.md`](admin/README.md).

`public/work-gallery` -> Work page, each folder representing a work card with `about.ja.md` / `about.en.md` as the Japanese / English description, `banner.png` as the card banner and the rest as the work card gallery.

It also makes the WebP versions the site shows. Encoded pictures are kept in `node_modules/.cache/isuzu-images`
(`src/utils/imageCache.js`), so only new or changed ones are encoded again; the last line it prints says how many.
Deleting that folder is safe: the next run encodes everything.


### `yarn start`

Runs `yarn build-images`, then the [Vite](https://vite.dev) dev server.\
Open [http://localhost:3000](http://localhost:3000) to view it in the browser. Edits are hot-reloaded.

### `yarn build`

Runs `yarn build-images`, type-checks with `tsc`, lints, then builds the app for production into the `build` folder.\
The build is minified, the filenames include hashes, and no source maps are emitted.

### `yarn preview`

Serves the production build from `build/` locally.

### `yarn lint`

Lints the project with ESLint.

### `yarn deploy`

Builds the app, then uploads `build/` to S3 with Cache-Control headers and invalidates CloudFront (`yarn push-s3`, see `scripts/push-s3.sh`).

## Fonts

The home page's fonts are served from the site itself, not from Google Fonts: Zen Kaku Gothic New (body text, weights 400, 500 and 700) and Bodoni Moda (the wordmark and headings). They come from the pinned Fontsource packages. Both are under the SIL Open Font License (`public/fonts/OFL.txt`).

Each `yarn start` and each build (the admin's too) cuts them down to the characters the page shows, read from `src/sidebar.json`, `src/assets/md/about.*.md` and the texts in the code: a Vite plugin, `scripts/homeFonts.mts`, writes a few small files and their CSS to `src/assets/fonts/` (which git ignores). `index.html` preloads the wordmark's.

Characters the build didn't see, as on a page the browser translated, still get the right font, only later: the browser then loads the whole Bodoni Moda file (`src/assets/css/fonts.css`), or the slices of Zen Kaku Gothic New it needs (Fontsource's, as a second font family; the home page loads their CSS last). To use another weight, or other letters in Bodoni Moda, change `scripts/homeFonts.mts`.
