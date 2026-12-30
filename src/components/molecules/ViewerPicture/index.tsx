import * as React from "react";
import CardMedia from "@mui/material/CardMedia";
import { GalleryPhotoData } from "components/molecules/PhotoRows";

/**
 * The picture in a click-to-enlarge viewer. Its thumbnail is on the page
 * already, so that is shown at once, in a box of the size the large picture
 * will have. The large one takes its place when it has loaded; if it never
 * does, the thumbnail stays.
 *
 * In a viewer that steps from work to work, `previous` and `next` are fetched
 * ahead once this picture is there.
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

  // Only when this picture is in, so they never slow it down, and stepping
  // quickly through the works doesn't download them all.
  React.useEffect(() => {
    if (!isLoaded) return;
    for (const neighbour of [next, previous]) {
      if (neighbour) new Image().src = neighbour.srcBig;
    }
  }, [isLoaded, next, previous]);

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
      // dialog's if that is narrower.
      style={{ width, maxWidth: "100%", aspectRatio: `${width} / ${height}` }}
    />
  );
}
