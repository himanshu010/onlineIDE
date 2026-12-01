import { useEffect, useState } from "react";

import type { EngineEvent, ToWorker, Viewport } from "./loader/engine";
import { layoutFor } from "./loader/stage";

/** Fired once the page is revealed; pages that start their own motion after the loader listen for it. */
export const LOADER_DONE = "loader:done";

export function loaderPending() {
  return typeof document !== "undefined" && document.documentElement.classList.contains("is-loading");
}

/** False while the first-visit loader still covers the page, so an entrance can wait for the reveal. */
export function useIntroDone() {
  const [done, setDone] = useState(() => !loaderPending());
  useEffect(() => {
    if (done) return;
    const onDone = () => setDone(true);
    window.addEventListener(LOADER_DONE, onDone);
    if (!loaderPending()) setDone(true);
    return () => window.removeEventListener(LOADER_DONE, onDone);
  }, [done]);
  return done;
}

function release() {
  const root = document.documentElement;
  if (!root.classList.contains("is-loading")) return;
  root.classList.remove("is-loading");
  if (!window.location.hash && window.scrollY !== 0) window.scrollTo(0, 0);
  window.dispatchEvent(new Event(LOADER_DONE));
}

const viewport = (): Viewport => ({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 });
/** If the tunnel has not drawn by then, the page is shown without it. */
const FIRST_FRAME_WAIT = 4000;
let started = false;

/**
 * The first-visit loader: a flight down a blue tunnel while the name flickers in, then the far end
 * opens onto the page. Its markup is in the page shell (templates/views/app.hbs) so the dark cover
 * is there before any script; it only runs when the head script set `html.is-loading` (first page
 * of a visit, motion allowed). The tunnel draws in a worker on an OffscreenCanvas where the browser
 * has one, so the page's thread stays free.
 */
export function Loader() {
  useEffect(() => {
    const root = document.documentElement;
    const el = document.getElementById("loader");
    const stage = el?.querySelector<HTMLElement>(".loader-frame");
    const surface = el?.querySelector<HTMLCanvasElement>(".loader-canvas");
    if (started || !loaderPending() || !el || !stage || !surface) return;
    started = true;
    const lines = [...el.querySelectorAll<HTMLElement>(".loader-line")];
    root.classList.add("loader-live");

    let post: (message: ToWorker) => void = () => {};
    let worker: Worker | null = null;
    let finished = false;
    let drawn = false;

    const fit = () => {
      const view = viewport();
      const { phone, fit: scale, frameHeight } = layoutFor(view);
      stage.style.height = `${frameHeight}px`;
      stage.style.transform = `scale(${scale})`;
      el.classList.toggle("is-phone", phone);
      return view;
    };
    const fadeLines = () => {
      for (const line of lines) {
        if (typeof line.animate === "function")
          line.animate(
            [
              { opacity: getComputedStyle(line).opacity, filter: "blur(0px)" },
              { opacity: 0, filter: "blur(8px)" },
            ],
            { duration: 1000, easing: "cubic-bezier(.45,0,.25,1)", fill: "forwards" },
          );
        else line.style.opacity = "0";
      }
    };
    const end = () => {
      finished = true;
      el.classList.add("is-off");
      worker?.terminate();
      worker = null;
      cleanup();
    };
    const fail = () => {
      if (finished) return;
      end();
      release();
    };
    const onEvent = (event: EngineEvent) => {
      if (finished) return;
      if (event === "first-frame") {
        drawn = true;
        el.classList.add("is-live");
      } else if (event === "fade-lines") fadeLines();
      else if (event === "reveal") release();
      else if (event === "gone") el.classList.add("is-gone");
      else if (event === "off") end();
      else fail();
    };

    const onResize = () => post({ type: "resize", view: fit() });
    const onVisibility = () => post({ type: document.hidden ? "pause" : "resume" });
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onMotion = () => motion.matches && post({ type: "skip" });
    function cleanup() {
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      motion.removeEventListener("change", onMotion);
      window.clearTimeout(watchdog);
    }
    const watchdog = window.setTimeout(() => !drawn && fail(), FIRST_FRAME_WAIT);
    const dark = root.classList.contains("dark");
    const view = fit();

    if ("transferControlToOffscreen" in HTMLCanvasElement.prototype && typeof Worker === "function") {
      try {
        worker = new Worker(new URL("./loader/worker.ts", import.meta.url), { type: "module" });
        worker.onmessage = (event: MessageEvent<EngineEvent>) => onEvent(event.data);
        worker.onerror = fail;
        const offscreen = surface.transferControlToOffscreen();
        const w = worker;
        post = (message) => w.postMessage(message);
        w.postMessage({ type: "start", canvas: offscreen, dark, view } satisfies ToWorker, [offscreen]);
      } catch {
        fail();
      }
    } else {
      import("./loader/engine")
        .then(({ createEngine }) => {
          if (finished) return;
          const engine = createEngine(surface, dark, onEvent, {
            raf: (cb) => requestAnimationFrame(cb),
            caf: (id) => cancelAnimationFrame(id),
            now: () => performance.now(),
          });
          post = (message) => {
            if (message.type === "resize") engine.resize(message.view);
            else if (message.type === "fonts") engine.fontsReady();
            else if (message.type === "pause") engine.pause();
            else if (message.type === "resume") engine.resume();
            else if (message.type === "skip") engine.skip();
            else if (message.type === "destroy") engine.destroy();
          };
          engine.start(view);
        })
        .catch(fail);
    }

    if (document.fonts?.ready) document.fonts.ready.then(() => post({ type: "fonts" }));
    else post({ type: "fonts" });
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    motion.addEventListener("change", onMotion);

    // No teardown: the loader lives as long as the page, and its canvas can be handed to a worker only
    // once, so React's development remount must not stop it (`started` keeps the remount out).
  }, []);

  return null;
}
