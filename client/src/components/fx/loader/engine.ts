import { darkPalette, lightPalette } from "./palette";
import { STAGE, layoutFor } from "./stage";
import { TUNING, Tunnel } from "./tunnel";

/**
 * The loader's timeline and drawing, with no DOM: it runs inside a worker on an OffscreenCanvas
 * where that exists, or on the page itself otherwise. Events go back to the page, which owns the
 * text, the classes and the reveal.
 *
 * Timeline: 1.6 s of assembly, then progress eases in over 3.4 s (held under 97 % until the fonts
 * are ready, 4 s at most). The camera boosts out at 84 %; at 100 % the panels dissolve, the lines
 * blur away at +0.51 s, the page is revealed at +0.68 s, the overlay fades at +0.98 s and is
 * removed at +1.61 s.
 */

export type Viewport = { width: number; height: number; dpr: number };
export type EngineEvent = "first-frame" | "fade-lines" | "reveal" | "gone" | "off" | "error";
export type Surface = { width: number; height: number; getContext(type: "2d"): unknown };

const FONT_WAIT = 4000;
const clamp = (v: number, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
const easeInOutSine = (t: number) => -(Math.cos(Math.PI * t) - 1) / 2;

type Scheduler = { raf: (cb: () => void) => number; caf: (id: number) => void; now: () => number };

export function createEngine(surface: Surface, dark: boolean, emit: (event: EngineEvent) => void, scheduler: Scheduler) {
  const ctx = surface.getContext("2d") as CanvasRenderingContext2D | null;
  if (!ctx) throw new Error("loader: 2D canvas unavailable");
  const tunnel = new Tunnel(surface as HTMLCanvasElement, ctx, dark ? darkPalette : lightPalette);

  let pausedFor = 0;
  let pausedAt = 0;
  let paused = false;
  const now = () => scheduler.now() - pausedFor;

  let shown = 0;
  let fontsReady = false;
  let fontDeadline = Infinity;
  let done = false;
  let rampAt = 0;
  let lastStep = 0;
  let lastFrame = 0;
  let clock = 0;
  let exitAt = 0;
  let exitSpeed = 0;
  let startAt = 0;
  let landAt = 0;
  let landFor = 720;
  let firstFrame = false;
  let revealed = false;
  let stopped = false;
  let raf = 0;
  let queue: { at: number; fn: () => void }[] = [];
  const after = (ms: number, fn: () => void) => queue.push({ at: now() + ms, fn });

  function resize(view: Viewport) {
    const dpr = Math.min(view.dpr || 1, 2);
    const { phone, fit } = layoutFor(view);
    if (phone) {
      const scale = view.width / STAGE.phoneView;
      // On phones the corridor stands upright: its aspect is swapped.
      tunnel.setProjection({ cx: STAGE.phoneW, cy: view.height / scale / 2, ax: 980 / 1650, ay: 1650 / 980, scale, dpr });
    } else tunnel.setProjection({ cx: STAGE.desktopW / 2, cy: view.height / fit / 2, ax: 1, ay: 1, scale: fit, dpr });
    surface.width = Math.round(view.width * dpr);
    surface.height = Math.round(view.height * dpr);
  }

  const cruise = () => TUNING.speed * (0.32 + shown ** 1.6 * (TUNING.ramp - 0.32));
  const beginExit = (t: number) => {
    if (exitAt) return;
    exitSpeed = cruise();
    exitAt = t;
  };

  function finish() {
    done = true;
    shown = 1;
    beginExit(now());
    const settle = 360;
    const landIn = Math.max(0, settle - 450);
    landFor = settle + 720 - landIn;
    after(landIn, () => (landAt = now()));
    after(settle + 150, () => emit("fade-lines"));
    after(settle + 320, () => {
      revealed = true;
      emit("reveal");
    });
    after(settle + 620, () => emit("gone"));
    after(settle + 1250, () => {
      stop();
      emit("off");
    });
  }

  function progress(t: number) {
    if (!fontsReady && t >= fontDeadline) fontsReady = true;
    const elapsed = (t - rampAt) / 1000;
    const dt = Math.min((t - lastStep) / 1000, 0.1);
    lastStep = t;
    let target = elapsed < 0 ? 0 : easeInOutSine(clamp(elapsed / TUNING.hold));
    if (!fontsReady) target = Math.min(target, 0.97);
    shown += (target - shown) * (1 - Math.exp(-9 * dt));
    if (!exitAt && fontsReady && shown >= 0.84) beginExit(t);
    if (elapsed >= TUNING.hold && fontsReady) finish();
  }

  function frame() {
    raf = scheduler.raf(frame);
    try {
      const t = now();
      const dt = Math.min((t - lastFrame) / 1000, 0.12);
      lastFrame = t;
      clock += dt;
      const speed = exitAt ? exitSpeed * (1 + TUNING.boost * clamp((t - exitAt) / (1000 * TUNING.exit)) ** 2.2) : cruise();
      tunnel.draw(speed, dt, t, Math.sin(0.55 * clock) * TUNING.sway, Math.cos(0.42 * clock) * TUNING.sway * 0.6, {
        shown,
        startAt,
        exitAt,
        landAt,
        landFor,
        done,
      });
      if (!firstFrame) {
        firstFrame = true;
        emit("first-frame");
      }
      if (!done) progress(t);
      if (queue.length) {
        const due = queue.filter((job) => job.at <= t).sort((a, b) => a.at - b.at);
        if (due.length) {
          queue = queue.filter((job) => job.at > t);
          for (const job of due) job.fn();
        }
      }
    } catch {
      stop();
      emit("error");
    }
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    scheduler.caf(raf);
    queue = [];
  }

  return {
    start(view: Viewport) {
      resize(view);
      tunnel.seedStars();
      const t = now();
      startAt = lastFrame = lastStep = t;
      rampAt = t + 1000 * TUNING.assemble;
      fontDeadline = t + FONT_WAIT;
      raf = scheduler.raf(frame);
    },
    resize,
    fontsReady() {
      fontsReady = true;
    },
    pause() {
      if (paused || stopped) return;
      paused = true;
      pausedAt = scheduler.now();
      scheduler.caf(raf);
    },
    resume() {
      if (!paused || stopped) return;
      pausedFor += scheduler.now() - pausedAt;
      paused = false;
      raf = scheduler.raf(frame);
    },
    skip() {
      if (stopped) return;
      stop();
      if (!revealed) {
        revealed = true;
        emit("reveal");
      }
      emit("off");
    },
    destroy: stop,
  };
}

export type Engine = ReturnType<typeof createEngine>;
export type ToWorker =
  | { type: "start"; canvas: OffscreenCanvas; dark: boolean; view: Viewport }
  | { type: "resize"; view: Viewport }
  | { type: "fonts" | "pause" | "resume" | "skip" | "destroy" };
