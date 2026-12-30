import * as React from "react";
import { makeStyles } from "tss-react/mui";
import IconButton from '@mui/material/IconButton';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import CloseIcon from '@mui/icons-material/Close';
import Dialog from "@mui/material/Dialog";
import SectionHeading from "components/molecules/SectionHeading";
import { GalleryPhotoData, GalleryPhotoSource, usePhotoAlts } from "components/molecules/PhotoRows";
import ViewerPicture from "components/molecules/ViewerPicture";
import galleryData from "gallery.json";
import { useLanguage } from "i18n/LanguageContext";

const useStyles = makeStyles()((theme) => ({
  // The viewer's arrows keep their place in the window, whatever the picture's
  // shape and however far it is scrolled. White on a dark disc with a light ring,
  // they show on light and dark pictures alike.
  arrow: {
    position: "fixed",
    top: "calc(50% - 24px)",
    color: "#fff",
    backgroundColor: "rgba(0, 0, 0, .55)",
    boxShadow: "0 0 0 1px rgba(255, 255, 255, .45)",
    // Quick taps are steps, not a double-tap zoom.
    touchAction: "manipulation",
    "&:hover": {
      backgroundColor: "rgba(0, 0, 0, .75)",
    },
    "&:focus-visible": {
      outline: "2px solid #fff",
      outlineOffset: -5,
    },
  },
  // Clear of the scrollbar a tall picture brings.
  previous: {
    left: 24,
    [theme.breakpoints.down("sm")]: {
      left: 4,
    },
  },
  next: {
    right: 24,
    [theme.breakpoints.down("sm")]: {
      right: 4,
    },
  },
  // The first work is shown large, uncropped, with the next two stacked
  // beside it; the rest follow in a grid of equal 4:5 tiles: three columns.
  //
  // The lead keeps its own shape (--lead-aspect, width / height) and sets the
  // block's height. The side column is as wide as two 4:5 tiles stacked to
  // that height need, but never narrower than one grid column, so a wide
  // lead doesn't squeeze them: they then turn a little wide themselves.
  // With W the block's width, a the lead's aspect and H its height:
  //   a·H + 16 + 0.4·(H − 16) = W  →  H = (W − 9.6px) / (a + 0.4)
  //   side = max((W − 32px) / 3, 0.4·(H − 16px))
  // On phones it is the old 2×2 block: a 4:5 lead across both columns, the
  // two side works as ordinary tiles below it.
  // The top block and the grid below it, one above the other.
  works: {
    display: "grid",
    gap: 16,
    [theme.breakpoints.down("sm")]: {
      gap: 10,
    },
  },
  top: {
    display: "grid",
    gridTemplateColumns:
      "minmax(0, 1fr) max(calc((100% - 32px) / 3), calc(0.4 * ((100% - 9.6px) / (var(--lead-aspect) + 0.4) - 16px)))",
    gap: 16,
    [theme.breakpoints.down("sm")]: {
      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
      gap: 10,
    },
  },
  lead: {
    aspectRatio: "var(--lead-aspect) / 1",
    [theme.breakpoints.down("sm")]: {
      gridColumn: "span 2",
      aspectRatio: "4 / 5",
    },
  },
  side: {
    display: "grid",
    gridTemplateRows: "repeat(2, minmax(0, 1fr))",
    gap: 16,
    // Its pictures must not size the row: the lead does.
    contain: "size",
    [theme.breakpoints.down("sm")]: {
      display: "contents",
    },
  },
  sideTile: {
    minHeight: 0,
    [theme.breakpoints.down("sm")]: {
      aspectRatio: "4 / 5",
    },
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: 16,
    [theme.breakpoints.down("sm")]: {
      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
      gap: 10,
    },
  },
  tile: {
    aspectRatio: "4 / 5",
  },
  card: {
    display: "block",
    width: "100%",
    height: "100%",
    padding: 0,
    border: 0,
    background: "#eee",
    overflow: "hidden",
    cursor: "zoom-in",
    "& img": {
      display: "block",
      width: "100%",
      height: "100%",
      objectFit: "cover",
      transition: "transform .7s cubic-bezier(.2,.7,.2,1)",
    },
    "&:hover img": {
      transform: "scale(1.04)",
    },
    "&:focus-visible": {
      outline: "2px solid #3f51b5",
      outlineOffset: 3,
    },
    "@media (prefers-reduced-motion: reduce)": {
      "& img": { transition: "none" },
      "&:hover img": { transform: "none" },
    },
  },
  closeButton: {
    position: 'absolute',
    right: theme.spacing(1),
    top: theme.spacing(1),
    color: theme.palette.grey[200],
  },
}));

const paintings: GalleryPhotoSource[] = galleryData.map((image) => {
  return {
    src: `${import.meta.env.BASE_URL}${image.locationSmall}`,
    srcBig: `${import.meta.env.BASE_URL}${image.locationLarge}`,
    width: image.width,
    height: image.height,
  };
});

export default function Gallery({ className }: { className?: string }) {
  const { classes, cx } = useStyles();
  const [currentIndex, setCurrentIndex] = React.useState(0);
  const [viewerIsOpen, setViewerIsOpen] = React.useState(false);
  const { t } = useLanguage();
  const photos = usePhotoAlts(paintings);
  const currentImage: GalleryPhotoData | undefined = photos[currentIndex];

  const openDialog = React.useCallback((index: number) => {
    setCurrentIndex(index);
    setViewerIsOpen(true);
  }, []);

  // The works go round: after the last comes the first, so neither arrow is
  // ever a dead end (or a disabled button that drops the keyboard focus).
  const wrap = (index: number) => (index + photos.length) % photos.length;
  const step = (by: 1 | -1) => setCurrentIndex((index) => wrap(index + by));

  const onViewerKeyDown = (event: React.KeyboardEvent) => {
    // With a modifier they are the browser's, such as Alt+Left to go back.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    step(event.key === "ArrowLeft" ? -1 : 1);
  };

  // The lead block needs a lead and two works beside it; with fewer, every
  // work is an ordinary tile.
  const featured = photos.length >= 3 ? photos.slice(0, 3) : [];
  const rest = photos.slice(featured.length);
  const lead = featured[0];
  // A size missing from gallery.json falls back to the tiles' 4:5, and so
  // does a shape beyond 1:4 or 4:1 (the works range from about 1:3.6 to
  // 16:9): much wider and the side works would shrink to nothing.
  const aspect = lead ? lead.width / lead.height : NaN;
  const leadAspect = aspect >= 1 / 4 && aspect <= 4 ? aspect : 4 / 5;

  const item = (photo: GalleryPhotoData, index: number, className: string) => (
    <div key={photo.src} role="listitem" className={className}>
      <button type="button" className={classes.card} onClick={() => openDialog(index)}>
        <img
          src={photo.src}
          alt={photo.alt}
          // The works start below the hero (and on phones below the
          // profile too): none competes with the hero's image.
          loading="lazy"
          decoding="async"
        />
      </button>
    </div>
  );

  return (
    <React.Fragment>
      <section className={className} aria-labelledby="home-works home-works-label">
        <SectionHeading id="home-works" title="Works" label={t("home.works")} size="large" />
        <div className={classes.works} aria-label={t("gallery.label")} role="list">
          {featured.length > 0 && (
            <div role="none" className={classes.top} style={{ "--lead-aspect": leadAspect } as React.CSSProperties}>
              {item(featured[0], 0, classes.lead)}
              <div role="none" className={classes.side}>
                {featured.slice(1).map((photo, i) => item(photo, i + 1, classes.sideTile))}
              </div>
            </div>
          )}
          {rest.length > 0 && (
            <div role="none" className={classes.grid}>
              {rest.map((photo, i) => item(photo, featured.length + i, classes.tile))}
            </div>
          )}
        </div>
      </section>
      <Dialog
        open={viewerIsOpen}
        onClose={() => setViewerIsOpen(false)}
        scroll="body"
        maxWidth="xl"
        onKeyDown={onViewerKeyDown}
      >
        {/* Live, so that a screen reader hears which work a step leads to. */}
        <div aria-live="polite">
          {currentImage && (
            <ViewerPicture
              photo={currentImage}
              previous={photos[wrap(currentIndex - 1)]}
              next={photos[wrap(currentIndex + 1)]}
            />
          )}
        </div>
        {photos.length > 1 && (
          <React.Fragment>
            <IconButton
              aria-label={t("gallery.previous")}
              className={cx(classes.arrow, classes.previous)}
              onClick={() => step(-1)}
            >
              <ChevronLeftIcon />
            </IconButton>
            <IconButton
              aria-label={t("gallery.next")}
              className={cx(classes.arrow, classes.next)}
              onClick={() => step(1)}
            >
              <ChevronRightIcon />
            </IconButton>
          </React.Fragment>
        )}
        <IconButton aria-label={t("common.close")} className={classes.closeButton} onClick={() => setViewerIsOpen(false)}>
          <CloseIcon />
        </IconButton>
      </Dialog>
    </React.Fragment>
  );
}
