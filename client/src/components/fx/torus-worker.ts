/// <reference lib="webworker" />
import { createTorus, type TorusBox, type TorusColours } from "./torus";

export type ToTorus =
  | { type: "start"; canvas: OffscreenCanvas; colours: TorusColours; box: TorusBox; still: boolean }
  | { type: "box"; box: TorusBox }
  | { type: "pointer"; x: number; y: number }
  | { type: "clear" }
  | { type: "run"; on: boolean }
  | { type: "colours"; colours: TorusColours };

// Draws the torus on an OffscreenCanvas: each frame sorts a few thousand faces, which on a
// slow phone is a long task, so it stays off the page's thread.
const scope = self as unknown as DedicatedWorkerGlobalScope;
const raf: (cb: (t: number) => void) => number =
  typeof scope.requestAnimationFrame === "function"
    ? (cb) => scope.requestAnimationFrame(cb)
    : (cb) => scope.setTimeout(() => cb(performance.now()), 16) as unknown as number;
const caf = (id: number) => (typeof scope.cancelAnimationFrame === "function" ? scope.cancelAnimationFrame(id) : scope.clearTimeout(id));

let torus: ReturnType<typeof createTorus> = null;
let colours: TorusColours | null = null;
let still = false;
let running = false;
let frame = 0;

const loop = (now: number) => {
  frame = 0;
  torus?.frame(now);
  if (running) frame = raf(loop);
};

scope.onmessage = (event: MessageEvent<ToTorus>) => {
  const m = event.data;
  if (m.type === "start") {
    colours = m.colours;
    still = m.still;
    torus = createTorus(m.canvas, () => colours!, m.box);
    torus?.setBox(m.box, still);
    if (still) torus?.drawStill();
    return;
  }
  if (!torus) return;
  if (m.type === "box") torus.setBox(m.box, still);
  else if (m.type === "pointer") torus.setPointer(m.x, m.y);
  else if (m.type === "clear") torus.clearPointer();
  else if (m.type === "colours") {
    colours = m.colours;
    if (still) torus.drawStill();
  } else if (m.type === "run") {
    running = m.on && !still;
    if (running && !frame) frame = raf(loop);
    if (!running && frame) {
      caf(frame);
      frame = 0;
    }
  }
};
