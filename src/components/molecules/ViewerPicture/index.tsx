import * as React from "react";
import CardMedia from "@mui/material/CardMedia";
import { GalleryPhotoData } from "components/molecules/PhotoRows";

/** Downloads pictures into the cache. Returns an effect's cleanup. */
function fetchAhead(sources: (string | undefined)[]) {
  const images = sources.filter((source) => source !== undefined).map((source) => {
    const image = new Image();
    image.src = source;
    return image;
  });
  // Held until the cleanup: the browser may drop an unused image before it is
  // loaded. Not cancelled there, as one of them is usually the next one shown.
  return () => {
    images.length = 0;
  };
}

/**
 * The picture in a click-to-enlarge viewer. Its thumbnail is on the page
 * already, so that is shown at once, in a box of the size the large picture
 * will have. The large one takes its place when it has loaded; if it never
 * does, the thumbnail stays.
 *
 * In a viewer that steps from work to work, `previous` and `next` are fetched
 * ahead: their thumbnails at once, the large ones when this picture is there.
 */
export default function ViewerPicture({
  photo,
  previous,
  next,
}: {
  photo: GalleryPhotoData;
  previous?: GalleryPhotoData;
  next?: GalleryPhotoData;
}) {
  const { src, srcBig, width, height, alt } = photo;
  const [loaded, setLoaded] = React.useState<string>();
  const isLoaded = loaded === srcBig;
  const ref = React.useRef<HTMLImageElement>(null);

  React.useEffect(() => {
    const large = new Image();
    large.onload = () => setLoaded(srcBig);
    // It isn't in the page yet, so the browser would put it behind the
    // thumbnails that are still loading.
    large.fetchPriority = "high";
    large.src = srcBig;
    return () => {
      large.onload = null;
      // Stepped past or closed: don't go on downloading it.
      large.removeAttribute("src");
    };
  }, [srcBig]);

  // The page only loads the thumbnails near the window, and the work before the
  // first one is at its very end.
  React.useEffect(() => fetchAhead([next?.src, previous?.src]), [next, previous]);

  // Only when this picture is in, so they never slow it down, and stepping
  // quickly through the works doesn't download them all.
  React.useEffect(
    () => (isLoaded ? fetchAhead([next?.srcBig, previous?.srcBig]) : undefined),
    [isLoaded, next, previous]
  );

  // The dialog takes the keyboard focus as it opens. If the picture is taller
  // than the window, the browser then scrolls down to its top edge, past the
  // margin above it: back up, before that can be seen. The next work starts at
  // its top, too, however far down this one was scrolled.
  React.useEffect(() => {
    const frame = requestAnimationFrame(() => ref.current?.closest(".MuiDialog-container")?.scrollTo(0, 0));
    return () => cancelAnimationFrame(frame);
  }, [src]);

  return (
    <CardMedia
      ref={ref}
      // A new element for each work: it never shows the previous one.
      key={src}
      component="img"
      src={isLoaded ? srcBig : src}
      alt={alt}
      // No blank frame while the large picture is decoded.
      decoding="sync"
      // What the large picture takes by itself: its own width, or the
      // dialog's if that is narrower. With the dialog's round corners.
      style={{ width, maxWidth: "100%", aspectRatio: `${width} / ${height}`, borderRadius: "inherit" }}
    />
  );
}
