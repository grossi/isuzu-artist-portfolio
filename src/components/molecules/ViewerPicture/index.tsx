import * as React from "react";
import CardMedia from "@mui/material/CardMedia";
import { GalleryPhotoData } from "components/molecules/PhotoRows";

/**
 * The picture in a click-to-enlarge viewer. Its thumbnail is on the page
 * already, so that is shown at once, in a box of the size the large picture
 * will have. The large one takes its place when it has loaded; if it never
 * does, the thumbnail stays.
 */
export default function ViewerPicture({ photo }: { photo: GalleryPhotoData }) {
  const { src, srcBig, width, height, alt } = photo;
  const [loaded, setLoaded] = React.useState<string>();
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
    };
  }, [srcBig]);

  // The dialog takes the keyboard focus as it opens. If the picture is taller
  // than the window, the browser then scrolls down to its top edge, past the
  // margin above it: back up, before that can be seen.
  React.useEffect(() => {
    const frame = requestAnimationFrame(() => ref.current?.closest(".MuiDialog-container")?.scrollTo(0, 0));
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <CardMedia
      ref={ref}
      // A new element for each work: it never shows the previous one.
      key={src}
      component="img"
      src={loaded === srcBig ? srcBig : src}
      alt={alt}
      // No blank frame while the large picture is decoded.
      decoding="sync"
      // What the large picture takes by itself: its own width, or the
      // dialog's if that is narrower.
      style={{ width, maxWidth: "100%", aspectRatio: `${width} / ${height}` }}
    />
  );
}
