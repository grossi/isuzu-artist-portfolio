import * as React from "react";
import { makeStyles } from "tss-react/mui";

// A picture with gently moving parts (swaying grass, hanging grapes, drifting
// light), drawn with WebGL from a scene made from the artwork's layers. The
// still picture shows first, and stays when motion is off, when WebGL is
// missing, or until every piece has loaded. The motion runs only while
// `active` and on screen.
//
// A scene folder holds scene.json, still.webp (the picture at rest),
// base.webp (what never moves) and the sheets of pieces (atlas*.webp). The
// parts are drawn in order, each from its place on a sheet, all with a single
// draw call; a moving part is displaced pixel by pixel in the fragment shader:
//   sway  rooted at its bottom (grass), the tips move most
//   hang  hanging from its top (grapes, leaves)
//   bow   held at both ends, sways in the middle
//   float moves whole on its own small loop and fades in and out (light)
// tools/moving-picture/cells.mjs relies on how far each kind can move a part:
// a change to that in the shader goes there too.

type Part = {
  type: "static" | "mover";
  x: number;
  y: number;
  w: number;
  h: number;
  sheet: number;
  sx: number;
  sy: number;
  kind?: "sway" | "hang" | "bow" | "float";
  amp?: number;
  period?: number;
  phase?: number;
  // Where the part can show as it moves: rectangles of the picture (x, y, w,
  // h after each other) that don't overlap. Only these are drawn. A scene
  // without them draws the part's whole box.
  cells?: number[];
};

type Scene = {
  width: number;
  height: number;
  loop: number;
  speed: number;
  base: string;
  // A hash of the base and the sheets, so a new export is never mixed with
  // cached old sheets.
  version?: string;
  atlases: { file: string; width: number; height: number }[];
  parts: Part[];
};

const KIND = { sway: 1, hang: 2, bow: 3, float: 4 } as const;

// Every corner carries its part's settings: aRect is the part's box, aSrc its
// place on its sheet, the sheet's texture unit and the part's kind, aMotion its
// amp, period and phase.
const VERTEX = `
attribute vec2 aP;
attribute vec4 aRect;
attribute vec4 aSrc;
attribute vec3 aMotion;
uniform vec2 uScene;
varying vec2 vP;
varying vec4 vRect;
varying vec4 vSrc;
varying vec3 vMotion;
void main() {
  vP = aP;
  vRect = aRect;
  vSrc = aSrc;
  vMotion = aMotion;
  vec2 clip = aP / uScene * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

// (A shader can only pick a texture by a constant, hence a line for each.)
const fragmentFor = (textures: number) => `
precision highp float;
uniform sampler2D uTex[${textures}];
uniform vec2 uSize[${textures}];
uniform float uTime;
varying vec2 vP;
varying vec4 vRect;
varying vec4 vSrc;
varying vec3 vMotion;
const float TAU = 6.2831853;
void main() {
  vec2 p = vP;
  vec2 s = p;
  float alpha = 1.0;
  int kind = int(vSrc.w + 0.5);
  float amp = vMotion.x, period = vMotion.y, phase = vMotion.z;
  float w = TAU * uTime / period + phase;
  float gust = 0.8 + 0.2 * sin(TAU * uTime / 12.0 + phase);
  if (kind == 1) {
    float k = pow(clamp((vRect.y + vRect.w - p.y) / vRect.w, 0.0, 1.0), 1.6);
    float dx = amp * gust * k * (sin(w - p.x * 0.006) + 0.35 * sin(2.0 * w + p.x * 0.013 + 1.3));
    s = p - vec2(dx, abs(dx) * 0.12);
  } else if (kind == 2 || kind == 3) {
    float r = clamp((p.y - vRect.y) / vRect.w, 0.0, 1.0);
    float k = kind == 2 ? pow(r, 1.3) : sin(3.14159 * r);
    float dx = amp * gust * k * (sin(w + p.x * 0.004) + 0.25 * sin(3.0 * w + p.x * 0.01));
    s = p - vec2(dx, 0.0);
  } else if (kind == 4) {
    vec2 c = vRect.xy + vRect.zw * 0.5;
    float t0 = TAU * uTime / period;
    vec2 d = amp * vec2(
      sin(t0 + phase + c.y * 0.004) * 0.7 + sin(2.0 * t0 + phase * 1.7) * 0.3,
      cos(t0 + phase * 1.3 + c.x * 0.004) * 0.7 + cos(3.0 * t0 + phase * 2.3) * 0.3);
    s = p - d;
    alpha = 0.2 + 0.8 * (0.5 + 0.5 * sin(2.0 * t0 + phase * 3.1));
  }
  vec2 local = s - vRect.xy;
  if (local.x < 0.0 || local.y < 0.0 || local.x > vRect.z || local.y > vRect.w) discard;
  vec2 at = vSrc.xy + local;
  ${Array.from({ length: textures }, (_, i) => `if (vSrc.z < ${i}.5) gl_FragColor = texture2D(uTex[${i}], at / uSize[${i}]) * alpha;`).join("\n  else ")}
}`;

// What each corner carries (see VERTEX), in numbers.
const ATTRIBUTES = [["aP", 2], ["aRect", 4], ["aSrc", 4], ["aMotion", 3]] as const;
const PER_CORNER = 13;
// A rectangle's two triangles.
const CORNERS = [[0, 0], [1, 0], [0, 1], [0, 1], [1, 0], [1, 1]];

// Every rectangle to draw, in order: the base, then each part's.
const cornersOf = (scene: Scene) => {
  const { width, height } = scene;
  const base: Part = { type: "static", x: 0, y: 0, w: width, h: height, sheet: -1, sx: 0, sy: 0 };
  const data: number[] = [];
  for (const part of [base, ...scene.parts]) {
    const { x, y, w, h, sx, sy, sheet, amp = 0, period = 1, phase = 0 } = part;
    const kind = part.type === "mover" && part.kind ? KIND[part.kind] : 0;
    const margin = kind ? Math.ceil(amp * 1.6 + 4) : 0;
    const cells = part.cells ?? [x - margin, y - margin, w + 2 * margin, h + 2 * margin];
    for (let i = 0; i < cells.length; i += 4) {
      for (const [right, bottom] of CORNERS) {
        data.push(cells[i] + right * cells[i + 2], cells[i + 1] + bottom * cells[i + 3], x, y, w, h, sx, sy, sheet + 1, kind, amp, period, phase);
      }
    }
  }
  return new Float32Array(data);
};

const useStyles = makeStyles()({
  root: {
    position: "relative",
    overflow: "hidden",
  },
  layer: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    display: "block",
  },
  canvas: {
    opacity: 0,
    transition: "opacity 0.4s",
  },
  ready: {
    opacity: 1,
  },
});

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    // onload rather than decode(): decode() can stall in a background tab.
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`can't load ${src}`));
    img.src = src;
  });

// The base or a sheet, kept as a file: it's only decoded on its way to the GPU.
type Piece = { src: string; file: Blob };

// (In the background, as a browser loads pictures.)
const loadPiece = async (src: string): Promise<Piece> => {
  const response = await fetch(src, { priority: "low" });
  if (!response.ok) throw new Error(`can't load ${src}`);
  return { src, file: await response.blob() };
};

// How far past the slide's edges the picture is still drawn, in canvas pixels
// (the browser blends neighbouring ones when it scales the canvas).
const EDGE = 8;

type Renderer = {
  // Puts a piece (0: the base, then the sheets) on the GPU. False if it can't
  // be, or if the renderer was disposed of meanwhile.
  upload: (unit: number, piece: Piece) => Promise<boolean>;
  // Draws only what shows of the picture's box from now on.
  crop: (box: DOMRect, shown: DOMRect) => void;
  draw: (time: number) => void;
  dispose: () => void;
};

// The canvas's WebGL, or null without one. Not a software-only WebGL
// (failIfMajorPerformanceCaveat): drawing the whole picture every frame on
// the CPU would be slow, so those get the still picture.
const getContext = (canvas: HTMLCanvasElement) =>
  canvas.getContext("webgl", { premultipliedAlpha: true, alpha: false, antialias: false, failIfMajorPerformanceCaveat: true });

// Whether the GPU takes textures as large as the scene's base and sheets
// (some phones stop at 2048 px; the first sheet is about 4000 px tall).
const fits = (gl: WebGLRenderingContext, scene: Scene) => {
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  return [scene, ...scene.atlases].every((size) => size.width <= max && size.height <= max);
};

// Sets up WebGL for a scene, or returns null when it can't (the context is
// lost, a shader doesn't compile). Its pictures are uploaded after that.
// Whatever it made is freed again on failure, and by dispose().
function createRenderer(gl: WebGLRenderingContext, scene: Scene): Renderer | null {
  if (gl.isContextLost() || !fits(gl, scene)) return null;
  const shaders: WebGLShader[] = [];
  const textures: WebGLTexture[] = [];
  const buffer = gl.createBuffer();
  const program = gl.createProgram();
  const free = () => {
    textures.forEach((tex) => gl.deleteTexture(tex));
    shaders.forEach((shader) => gl.deleteShader(shader));
    gl.deleteProgram(program);
    gl.deleteBuffer(buffer);
  };
  const fail = () => {
    free();
    return null;
  };
  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    shaders.push(shader);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
  };
  const vertex = compile(gl.VERTEX_SHADER, VERTEX);
  const sizes = [scene, ...scene.atlases];
  const fragment = compile(gl.FRAGMENT_SHADER, fragmentFor(sizes.length));
  if (!vertex || !fragment || !program || !buffer) return fail();
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return fail();
  gl.useProgram(program);
  const corners = cornersOf(scene);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);
  let offset = 0;
  for (const [name, size] of ATTRIBUTES) {
    const attribute = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(attribute);
    gl.vertexAttribPointer(attribute, size, gl.FLOAT, false, PER_CORNER * 4, offset * 4);
    offset += size;
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  // (For the <img> of upload(): WebGL takes an ImageBitmap as it is.)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  // Each picture keeps a texture unit of its own.
  sizes.forEach((_, unit) => {
    const tex = gl.createTexture();
    if (tex) textures.push(tex);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  });
  // The browser may give a smaller drawing buffer than asked for; the
  // picture is scaled to whatever it is.
  const { drawingBufferWidth: bufferW, drawingBufferHeight: bufferH } = gl;
  gl.viewport(0, 0, bufferW, bufferH);
  gl.uniform1iv(gl.getUniformLocation(program, "uTex"), sizes.map((_, unit) => unit));
  gl.uniform2fv(gl.getUniformLocation(program, "uSize"), sizes.flatMap((size) => [size.width, size.height]));
  gl.uniform2f(gl.getUniformLocation(program, "uScene"), scene.width, scene.height);
  const uTime = gl.getUniformLocation(program, "uTime");

  let live = true;
  // Whether the last piece reached the GPU (an out-of-memory phone may refuse).
  const sent = () => live && gl.getError() === gl.NO_ERROR;

  // Decoded off the main thread, which is most of the work; only the copy to
  // the GPU is left to it. (Whole, not in slices cut from the bitmap: Safari
  // multiplies the colours of those by the alpha twice.)
  const uploadBitmap = async (unit: number, file: Blob) => {
    const picture = await createImageBitmap(file, { premultiplyAlpha: "premultiply" });
    try {
      if (!live) return false;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
      return sent();
    } finally {
      picture.close();
    }
  };

  // From an <img>, decoded on the way, for a browser that can't do that. (By its
  // address, cached by now: the site's security policy has no blob: pictures.)
  const uploadImage = async (unit: number, src: string) => {
    const img = await loadImage(src);
    if (!live) return false;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    return sent();
  };

  return {
    upload: (unit, { src, file }) => uploadBitmap(unit, file).catch(() => uploadImage(unit, src)).catch(() => false),
    crop: (box, shown) => {
      const x = bufferW / box.width, y = bufferH / box.height;
      const left = Math.max(0, Math.floor((shown.left - box.left) * x) - EDGE);
      const right = Math.min(bufferW, Math.ceil((shown.right - box.left) * x) + EDGE);
      // (WebGL counts from the bottom.)
      const bottom = Math.max(0, Math.floor((box.bottom - shown.bottom) * y) - EDGE);
      const top = Math.min(bufferH, Math.ceil((box.bottom - shown.top) * y) + EDGE);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(left, bottom, Math.max(0, right - left), Math.max(0, top - bottom));
    },
    draw: (time) => {
      // (The base isn't opaque everywhere: drawn twice in the same frame, it
      // would show through itself.)
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(uTime, time);
      gl.drawArrays(gl.TRIANGLES, 0, corners.length / PER_CORNER);
    },
    dispose: () => {
      if (!live) return;
      live = false;
      free();
    },
  };
}

type Props = {
  // The scene folder, ending in "/". The box's size (and so the picture's
  // aspect) is the caller's. Its parent must hide what sticks out of it
  // (overflow: hidden): the motion is only drawn inside the parent.
  scene: string;
  active: boolean;
  // Called once the still picture has loaded (or failed), so the caller can
  // start fetching what comes next.
  onStillLoad?: () => void;
  // Shown instead if the still picture can't be loaded.
  fallback?: string;
  className?: string;
  style?: React.CSSProperties;
};

export default function MovingPicture({ scene: folder, active, onStillLoad, fallback, className, style }: Props) {
  const { classes, cx } = useStyles();
  const rootRef = React.useRef<HTMLDivElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const rendererRef = React.useRef<{ renderer: Renderer; scene: Scene } | null>(null);
  const [stillSrc, setStillSrc] = React.useState(`${folder}still.webp`);
  const [stillDone, setStillDone] = React.useState(false);
  const [ready, setReady] = React.useState(false);
  const [onScreen, setOnScreen] = React.useState(true);
  const [reducedMotion] = React.useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
  const stillLoaded = () => {
    if (stillDone) return;
    setStillDone(true);
    onStillLoad?.();
  };
  const stillFailed = () => {
    if (fallback && stillSrc !== fallback) {
      setStillSrc(fallback);
      return;
    }
    stillLoaded();
  };

  // The pieces and WebGL, once the still picture is in (it is what shows
  // first, so it gets the bandwidth). Not for visitors who asked for less
  // motion, nor for a copy of the slide made by the carousel (it never shows
  // long). Whatever fails, the still picture stays.
  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!stillDone || !canvas || reducedMotion || rootRef.current?.closest(".slick-cloned")) return;
    // Nothing to download without WebGL.
    const gl = getContext(canvas);
    if (!gl) return;
    let cancelled = false;
    let loaded: { scene: Scene; pieces: Piece[] } | null = null;
    const start = async () => {
      if (cancelled || !loaded) return;
      const { scene, pieces } = loaded;
      canvas.width = scene.width;
      canvas.height = scene.height;
      const renderer = createRenderer(gl, scene);
      if (!renderer) return;
      rendererRef.current = { renderer, scene };
      // One after the other: decoded, they take up a lot of memory.
      for (const [unit, piece] of pieces.entries()) {
        // First lets the page do something else. (Not requestAnimationFrame: a
        // background tab gets no frames.)
        await new Promise((resolve) => setTimeout(resolve));
        if (!(await renderer.upload(unit, piece))) return renderer.dispose();
      }
      renderer.draw(0);
      setReady(true);
    };
    // Frees the renderer, and stops an upload that's still going.
    const stop = () => {
      rendererRef.current?.renderer.dispose();
      rendererRef.current = null;
      setReady(false);
    };
    // A lost context (the GPU reset, or the browser reclaimed it) shows the
    // still picture again until it's restored.
    const lost = (event: Event) => {
      event.preventDefault();
      stop();
    };
    canvas.addEventListener("webglcontextlost", lost);
    canvas.addEventListener("webglcontextrestored", start);
    fetch(`${folder}scene.json`)
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((scene: Scene) => {
        // (A context lost meanwhile can't say what fits: the pieces load
        // anyway, and start() checks again once it's restored.)
        if (cancelled || (!gl.isContextLost() && !fits(gl, scene))) return;
        const url = (file: string) => `${folder}${file}${scene.version ? `?v=${encodeURIComponent(scene.version)}` : ""}`;
        return Promise.all([scene.base, ...scene.atlases.map((sheet) => sheet.file)].map((file) => loadPiece(url(file)))).then((pieces) => {
          loaded = { scene, pieces };
          return start();
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", start);
      stop();
      // Hands the context back too: a browser keeps only so many, and each
      // visit to the home page makes a new canvas. (This effect only runs
      // again on a new canvas, but for a dev hot reload, which then shows the
      // still picture.)
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, [folder, stillDone, reducedMotion]);

  React.useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting));
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  // The motion: only while the slide shows and is on screen. (A hidden tab
  // gets no animation frames.) The canvas shows only then too: a slide
  // coming back (or the carousel's copy giving way to it after the last
  // slide) shows the still picture, and the motion fades in over it, instead
  // of a pose frozen when it last moved.
  const moving = ready && active && onScreen;
  React.useEffect(() => {
    const current = rendererRef.current;
    const root = rootRef.current;
    if (!moving || !current || !root?.parentElement) return;
    const slide = root.parentElement;
    const { renderer, scene: s } = current;
    let frame = 0;
    let time = 0;
    const tick = (now: number) => {
      time = ((now / 1000) * s.speed) % s.loop;
      renderer.draw(time);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    // Only what the slide shows of the picture is drawn. (Called once now, then
    // when either changes size, before the browser paints: drawn again there,
    // so what has just come into view isn't black for a frame.)
    const observer = new ResizeObserver(() => {
      renderer.crop(root.getBoundingClientRect(), slide.getBoundingClientRect());
      renderer.draw(time);
    });
    observer.observe(root);
    observer.observe(slide);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [moving]);

  return (
    <div ref={rootRef} className={cx(classes.root, className)} style={style}>
      {/* The still picture, at once: every scene has one by this name. */}
      <img className={classes.layer} src={stillSrc} alt="" fetchPriority="high" onLoad={stillLoaded} onError={stillFailed} />

      {/* Sized to the scene once it has loaded; CSS scales it to the box. */}
      <canvas ref={canvasRef} className={cx(classes.layer, classes.canvas, moving && classes.ready)} aria-hidden="true" />
    </div>
  );
}
