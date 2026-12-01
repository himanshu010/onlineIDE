import { useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import { STAGE_H, STAGE_W, createTorus, type TorusBox, type TorusColours } from "./torus";
import type { ToTorus } from "./torus-worker";

const hex = (value: string): [number, number, number] => {
  const v = value.trim().replace("#", "");
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
};

function readColours(): TorusColours {
  const style = getComputedStyle(document.documentElement);
  const dark = document.documentElement.classList.contains("dark");
  return {
    band: hex(style.getPropertyValue("--glow-a") || "#3b82f6"),
    back: [125, 125, 125],
    // The band's unlit side: a deep blue of the same luminance as the reference's.
    bandShade: [0, 19, 59],
    backShade: [38, 38, 40],
    line: dark ? "#d4d4d8" : "#111111",
    speck: "rgba(255,255,255,.92)",
  };
}

const canOffload = () => typeof Worker === "function" && "transferControlToOffscreen" in HTMLCanvasElement.prototype;

/**
 * Runs while at least 30 % is on screen and the tab is visible; reduced motion draws one still
 * frame. Drawn in a worker where the canvas can be handed over, otherwise on the page.
 */
export function Torus({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const prefersStill = useReducedMotion();
  // Nothing starts until the reduced-motion preference is known (one render after mount): this
  // canvas sits near the fold, and a canvas handed to a worker cannot be taken back, so starting on
  // the first render would start, drop and restart a worker under reduced motion.
  const [settled, setSettled] = useState(false);
  useEffect(() => setSettled(true), []);
  const reduce = settled && Boolean(prefersStill);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const canvas = ref.current;
    if (!settled || !canvas) return;
    const measure = (): TorusBox => {
      const r = canvas.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height, dpr: window.devicePixelRatio || 1 };
    };
    let send: (message: ToTorus) => void = () => {};
    let worker: Worker | null = null;
    let started = false;

    // Started a screen ahead of view, not on mount: it sits far below the fold, and by then the
    // reduced-motion preference (known one render after hydration) has settled.
    const start = () => {
      if (started) return;
      started = true;
      if (canOffload()) {
        worker = new Worker(new URL("./torus-worker.ts", import.meta.url), { type: "module" });
        const w = worker;
        const offscreen = canvas.transferControlToOffscreen();
        w.postMessage({ type: "start", canvas: offscreen, colours: readColours(), box: measure(), still: reduce } satisfies ToTorus, [offscreen]);
        send = (message) => w.postMessage(message);
        return;
      }
      let colours = readColours();
      const t = createTorus(canvas, () => colours, measure());
      if (!t) return;
      t.setBox(measure(), reduce);
      if (reduce) t.drawStill();
      let raf = 0;
      let running = false;
      const loop = (now: number) => {
        raf = 0;
        t.frame(now);
        if (running) raf = requestAnimationFrame(loop);
      };
      send = (message) => {
        if (message.type === "box") t.setBox(message.box, reduce);
        else if (message.type === "pointer") t.setPointer(message.x, message.y);
        else if (message.type === "clear") t.clearPointer();
        else if (message.type === "colours") {
          colours = message.colours;
          if (reduce) t.drawStill();
        } else if (message.type === "run") {
          running = message.on && !reduce;
          if (running && !raf) raf = requestAnimationFrame(loop);
          if (!running && raf) {
            cancelAnimationFrame(raf);
            raf = 0;
          }
        }
      };
    };

    let seen = false;
    let visible = !document.hidden;
    let pending = 0;
    const update = () => send({ type: "run", on: seen && visible });
    // The box and the pointer only matter while it is on screen.
    const onLayout = () => {
      if (!pending && seen)
        pending = requestAnimationFrame(() => {
          pending = 0;
          send({ type: "box", box: measure() });
        });
    };
    const onMove = (event: PointerEvent) => seen && send({ type: "pointer", x: event.clientX, y: event.clientY });
    const onLeave = () => send({ type: "clear" });
    const onVisibility = () => {
      visible = !document.hidden;
      update();
    };
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio > 0.3) {
            if (!seen) send({ type: "box", box: measure() });
            seen = true;
            setShown(true);
          } else if (!entry.isIntersecting) seen = false;
        }
        update();
      },
      { threshold: [0, 0.3, 0.6] },
    );
    const near = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        near.disconnect();
        start();
        update();
      },
      { rootMargin: "100% 0px" },
    );
    const theme = new MutationObserver(() => send({ type: "colours", colours: readColours() }));
    near.observe(canvas);
    io.observe(canvas);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener("resize", onLayout);
    window.addEventListener("scroll", onLayout, { passive: true });
    if (!reduce) {
      window.addEventListener("pointermove", onMove, { passive: true });
      document.addEventListener("pointerleave", onLeave);
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      send({ type: "run", on: false });
      worker?.terminate();
      near.disconnect();
      cancelAnimationFrame(pending);
      io.disconnect();
      theme.disconnect();
      window.removeEventListener("resize", onLayout);
      window.removeEventListener("scroll", onLayout);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [settled, reduce]);

  // Keyed on the preference: a canvas handed to a worker cannot be taken back.
  return (
    <canvas
      aria-hidden="true"
      className={cn("torus-canvas block", shown && "is-in", className)}
      height={STAGE_H}
      key={reduce ? "still" : "live"}
      ref={ref}
      width={STAGE_W}
    />
  );
}
