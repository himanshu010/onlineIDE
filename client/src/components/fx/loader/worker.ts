/// <reference lib="webworker" />
import { createEngine, type Engine, type ToWorker } from "./engine";

// Draws the loader on an OffscreenCanvas so the page's own thread stays free while it plays.
const scope = self as unknown as DedicatedWorkerGlobalScope;
const raf: (cb: () => void) => number =
  typeof scope.requestAnimationFrame === "function" ? (cb) => scope.requestAnimationFrame(cb) : (cb) => scope.setTimeout(cb, 16) as unknown as number;
const caf = (id: number) => (typeof scope.cancelAnimationFrame === "function" ? scope.cancelAnimationFrame(id) : scope.clearTimeout(id));

let engine: Engine | null = null;

scope.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === "start") {
    try {
      engine = createEngine(message.canvas, message.dark, (type) => scope.postMessage(type), { raf, caf, now: () => performance.now() });
      engine.start(message.view);
    } catch {
      scope.postMessage("error");
    }
    return;
  }
  if (!engine) return;
  if (message.type === "resize") engine.resize(message.view);
  else if (message.type === "fonts") engine.fontsReady();
  else if (message.type === "pause") engine.pause();
  else if (message.type === "resume") engine.resume();
  else if (message.type === "skip") engine.skip();
  else if (message.type === "destroy") engine.destroy();
};
