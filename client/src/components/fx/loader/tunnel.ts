/**
 * The loader's tunnel: a rectangular corridor of panels flown through on a 2D canvas, with stars,
 * a glow where it bends out of sight, and an exit that opens onto the page and dissolves the panels.
 * Units are world units on a 1440-wide stage (360-wide on phones); see docs/redesign/slash-docs-study.md.
 */

export type RGB = readonly [number, number, number];
type Ramp = readonly (readonly [number, RGB])[];

export type TunnelPalette = {
  /** Panel colours early in the load, sampled by the flow field (0 dark to 1 bright). */
  early: Ramp;
  /** The same, late in the load; the two are mixed as the load completes. */
  late: Ramp;
  /** Colour panels lean toward deep in the tunnel and along the assembling wires. */
  hot: RGB;
  /** Colour of the far end. */
  pale: RGB;
  /** Wire colour early; it whitens as the palette lifts. */
  wire: RGB;
  /** Haze round the far end: centre, middle, edge (alpha is applied per frame). */
  haze: readonly [RGB, RGB, RGB];
  /** Bright core at the far end: inner, middle, edge (the centre is white). */
  core: readonly [RGB, RGB, RGB];
  /** Exit glow stops: centre, middle, outer, edge. */
  exitGlow: readonly [RGB, RGB, RGB, RGB];
};

export const TUNING = {
  hold: 3.4, // s the progress takes to ease from 0 to 1, after assembly
  assemble: 1.6, // s of wireframe and panel assembly before progress starts
  speed: 1150, // units/s at the start
  ramp: 3.2, // speed multiplier reached at full progress
  depth: 6000,
  sway: 14,
  stars: 120,
  focal: 280,
  focus: 1300,
  bokeh: 1,
  exit: 1.9, // s for the far end to reach the camera
  boost: 3, // extra speed multiplier during the exit
  bend: 2.6,
  flow: 2.2,
  glassBlur: 16,
  glowDelay: 0.95,
} as const;

const TUBE = { halfW: 1650, halfH: 980, cellsX: 12, cellsY: 8, ring: 300 } as const;
const APERTURE_STEPS = Array.from({ length: 17 }, (_, i) => 0.2 + i * 0.05);

const clamp = (v: number, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
const smooth = (t: number) => t * t * (3 - 2 * t);
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const rgba = (c: RGB, a: number) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a.toFixed(3)})`;

function sampleRamp(ramp: Ramp, t: number): RGB {
  for (let i = 1; i < ramp.length; i++) {
    if (t <= ramp[i][0]) {
      const [t0, c0] = ramp[i - 1];
      const [t1, c1] = ramp[i];
      return mix(c0, c1, smooth((t - t0) / (t1 - t0)));
    }
  }
  return ramp[ramp.length - 1][1];
}

/** Slow interference of sines along the tunnel: decides which panels glow, and drifts with time. */
function flowField(around: number, along: number, seconds: number) {
  const r = seconds * TUNING.flow;
  return (
    0.5 +
    0.22 * Math.sin(0.0019 * around + 0.45 * r + 1.6 * Math.sin(0.0011 * along + 0.23 * r)) +
    0.2 * Math.sin(0.0015 * along - 0.6 * r + 1.4 * Math.cos(0.0012 * around - 0.31 * r)) +
    0.12 * Math.sin(0.0009 * (around + along) + 0.37 * r)
  );
}

const { halfW: W, halfH: H } = TUBE;
/** Walls: 0 floor, 1 ceiling, 2 left, 3 right; `a` runs across the wall. */
const wallPoint = (wall: number, a: number, z: number): [number, number, number] =>
  wall === 0 ? [a, H, z] : wall === 1 ? [a, -H, z] : wall === 2 ? [-W, a, z] : [W, a, z];
/** Distance round the cross-section, so the flow field wraps the corners continuously. */
const around = (wall: number, a: number) =>
  wall === 0 ? a + W : wall === 2 ? 2 * W + H - a : wall === 1 ? 2 * W + 2 * H + (W - a) : 4 * W + 2 * H + (a + H);

type Projection = { cx: number; cy: number; ax: number; ay: number; scale: number; dpr: number };
type Quad = [number, number][];
type Star = { x: number; y: number; z: number; r: number };

export type FrameState = {
  /** Eased progress 0..1. */
  shown: number;
  startAt: number;
  exitAt: number;
  landAt: number;
  landFor: number;
  done: boolean;
};

export class Tunnel {
  private p: Projection = { cx: 720, cy: 360, ax: 1, ay: 1, scale: 1, dpr: 1 };
  private camZ = 0;
  private palMix = 0;
  private stars: Star[] = [];
  // Inside the worker there is no document, only OffscreenCanvas.
  private glass: HTMLCanvasElement | OffscreenCanvas = typeof document === "undefined" ? new OffscreenCanvas(2, 2) : document.createElement("canvas");

  private canvas: { width: number; height: number };
  private ctx: CanvasRenderingContext2D;
  private pal: TunnelPalette;

  constructor(canvas: { width: number; height: number }, ctx: CanvasRenderingContext2D, pal: TunnelPalette) {
    this.canvas = canvas;
    this.ctx = ctx;
    this.pal = pal;
  }

  setProjection(p: Projection) {
    this.p = p;
  }

  seedStars() {
    this.stars = Array.from({ length: TUNING.stars }, () => {
      const s = { x: 0, y: 0, z: 0, r: 1 };
      this.respawn(s, true);
      return s;
    });
  }

  private respawn(s: Star, anywhere: boolean) {
    s.x = 1500 * (2 * Math.random() - 1);
    s.y = 880 * (2 * Math.random() - 1);
    s.z = anywhere ? -Math.random() * TUNING.depth * 1.15 : -TUNING.depth * 1.15;
    s.r = 0.9 + 1.4 * Math.random();
  }

  /** Circle of confusion: stars away from the focus distance grow soft. */
  private static blurRadius(z: number) {
    const f = TUNING.focal;
    return Math.min(4300 * Math.abs(1 / (f - z) - 1 / (f + TUNING.focus)) * TUNING.bokeh, 14);
  }

  /** The corridor curves right (and slightly down) with depth squared. */
  private static bend(z: number) {
    const e = Math.max(0, -z) / (1.2 * TUNING.depth);
    return [3600 * TUNING.bend * e * e, 160 * TUNING.bend * e * e] as const;
  }

  private project(x: number, y: number, z: number, swayX: number, swayY: number): [number, number, number] {
    const { cx, cy, ax, ay, scale, dpr } = this.p;
    const s = TUNING.focal / (TUNING.focal - z);
    const [bx, by] = Tunnel.bend(z);
    return [(cx + (x + bx - swayX) * s * ax) * scale * dpr, (cy + (y + by - swayY) * s * ay) * scale * dpr, s];
  }

  private colour(t: number): RGB {
    const k = clamp(t);
    return mix(sampleRamp(this.pal.early, k), sampleRamp(this.pal.late, k), this.palMix);
  }

  private static farZ(exitT: number, exiting: boolean) {
    const far = 1.2 * TUNING.depth;
    return exiting ? (-0.5 * TUNING.focal + far) * exitT ** 2.4 - far : -far;
  }

  private glassFor(w: number, h: number) {
    const gw = Math.max(2, Math.round(w / 2));
    const gh = Math.max(2, Math.round(h / 2));
    if (this.glass.width !== gw || this.glass.height !== gh) {
      this.glass.width = gw;
      this.glass.height = gh;
    }
    return this.glass;
  }

  draw(speed: number, dt: number, now: number, swayX: number, swayY: number, st: FrameState) {
    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const { dpr, scale } = this.p;
    const f = TUNING.focal;
    const near = 0.55 * f;
    const seconds = now / 1000;
    const proj = (x: number, y: number, z: number) => this.project(x, y, z, swayX, swayY);
    const exiting = st.exitAt > 0;
    const exitT = exiting ? clamp((now - st.exitAt) / (1000 * TUNING.exit)) : 0;
    const farZ = Tunnel.farZ(exitT, exiting);

    const asm = clamp((now - st.startAt) / (1000 * TUNING.assemble));
    const asmEase = smooth(clamp((asm - 0.02) / 0.72));
    const hole = exiting ? smooth(clamp(exitT / 0.35)) : 0;
    const land = st.landAt ? clamp((now - st.landAt) / st.landFor) : 0;
    this.camZ += speed * dt;

    const shownK = clamp(st.shown) ** 2.1;
    const lift = exiting ? smooth(clamp((now - st.exitAt) / (1000 * TUNING.exit * 0.38))) : 0;
    this.palMix = shownK + (1 - shownK) * lift;

    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = rgba(this.colour(0.15 + 0.82 * smooth(this.palMix)), 1);
    ctx.fillRect(0, 0, cw, ch);

    // The far end, and how much of it the bend leaves visible.
    const a = proj(-W, -H, farZ);
    const b = proj(W, H, farZ);
    const endX = a[0];
    const endY = a[1];
    const endW = b[0] - a[0];
    const endH = b[1] - a[1];
    let box: [number, number, number, number] | null = null;
    let endVisible = false;
    let l = -1e9, t = -1e9, r = 1e9, btm = 1e9;
    for (let i = 0; i < APERTURE_STEPS.length; i++) {
      const p0 = proj(-W, -H, farZ * APERTURE_STEPS[i]);
      const p1 = proj(W, H, farZ * APERTURE_STEPS[i]);
      const nl = Math.max(l, p0[0]), nt = Math.max(t, p0[1]), nr = Math.min(r, p1[0]), nb = Math.min(btm, p1[1]);
      if (nr - nl < 2 || nb - nt < 2) break;
      box = [(l = nl), (t = nt), (r = nr), (btm = nb)];
      if (i === APERTURE_STEPS.length - 1) endVisible = r - l > 0.55 * endW;
    }
    let gx = endX + endW / 2;
    let gy = endY + endH / 2;
    let clipRight = cw;
    if (box) {
      gy = (box[1] + box[3]) / 2;
      gx = endVisible ? endX + endW / 2 : box[2] - Math.min(0.1 * (box[2] - box[0]), 26 * dpr);
      clipRight = box[2];
    }
    const centre = exiting ? smooth(clamp(exitT / 0.5)) : 0;
    gx += (endX + endW / 2 - gx) * centre;
    gy += (endY + endH / 2 - gy) * centre;
    clipRight += (cw - clipRight) * centre;

    const big = Math.max(endW, endH);
    const late = smooth(clamp((st.shown - 0.5) / 0.25));
    const [g0, g1, g2] = this.pal.haze;
    ctx.globalCompositeOperation = "lighter";
    const haze = (1 - clamp(exitT / 0.42)) * (0.35 + 0.65 * asmEase) * late;
    const hazeGrad = ctx.createRadialGradient(gx, gy, 0.2 * big, gx, gy, 2.6 * big + 120 * dpr);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, Math.max(0, clipRight - dpr), ch);
    ctx.clip();
    hazeGrad.addColorStop(0, rgba(g0, 0.55 * haze));
    hazeGrad.addColorStop(0.25, rgba(g1, 0.28 * haze));
    hazeGrad.addColorStop(1, rgba(g2, 0));
    ctx.fillStyle = hazeGrad;
    ctx.fillRect(0, 0, cw, ch);
    ctx.globalCompositeOperation = "source-over";
    const coreR = big * (0.28 + 0.62 * asmEase) + 30 * dpr * asmEase;
    const core = asmEase * (1 - 0.6 * clamp(exitT / 0.6)) * late;
    if (core > 0.004) {
      const cg = ctx.createRadialGradient(gx, gy, 0, gx, gy, coreR);
      cg.addColorStop(0, rgba([255, 255, 255], core));
      const [c1, c2, c3] = this.pal.core;
      cg.addColorStop(0.3, rgba(c1, 0.92 * core));
      cg.addColorStop(0.62, rgba(c2, 0.62 * core));
      cg.addColorStop(1, rgba(c3, 0));
      ctx.fillStyle = cg;
      ctx.fillRect(gx - coreR, gy - coreR, 2 * coreR, 2 * coreR);
    }
    ctx.restore();
    // restore() brings back the additive mode that was set before save(); the panels must paint over.
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;

    // The far end opens onto the page as the exit begins, feathered over four steps.
    if (hole > 0.004) {
      ctx.globalCompositeOperation = "destination-out";
      ctx.globalAlpha = hole;
      ctx.fillRect(endX, endY, endW, endH);
      const feather = Math.max(4 * dpr, 0.08 * Math.min(endW, endH));
      for (let k = 1; k <= 4; k++) {
        ctx.globalAlpha = (0.22 * hole) / k;
        ctx.fillRect(endX - feather * k, endY - feather * k, endW + feather * k * 2, endH + feather * k * 2);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    }

    // Panels go to a half-size layer that is drawn twice, sharp and blurred, for the bloom.
    const ringPhase = this.camZ % TUBE.ring;
    const glass = this.glassFor(cw, ch);
    const g = glass.getContext("2d") as CanvasRenderingContext2D;
    const gs = glass.width / cw;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, glass.width, glass.height);
    g.setTransform(gs, 0, 0, gs, 0, 0);
    const span = Math.max(1, near - farZ);
    const logNear = Math.log(f - near);
    const logSpan = Math.max(1e-6, Math.log(f - farZ) - logNear);
    const segments = Math.ceil((near - farZ) / TUBE.ring) + 1;

    // Each segment is clipped to the opening of every ring nearer than it, so the bend hides what it should.
    const apertures: [number, number, number, number][] = [];
    let ap: [number, number, number, number] = [-1e9, -1e9, 1e9, 1e9];
    const pad = 1.5 * dpr;
    for (let k = 0; k <= segments; k++) {
      const z = Math.min(near - k * TUBE.ring + ringPhase, near);
      if (z > farZ) {
        const p0 = proj(-W, -H, z);
        const p1 = proj(W, H, z);
        ap = [Math.max(ap[0], p0[0]), Math.max(ap[1], p0[1]), Math.min(ap[2], p1[0]), Math.min(ap[3], p1[1])];
      }
      apertures[k] = [ap[0] - pad, ap[1] - pad, ap[2] + pad, ap[3] + pad];
    }
    const clipTo = (c: CanvasRenderingContext2D, k: number, grow = 0) => {
      const q = apertures[k];
      c.beginPath();
      c.rect(q[0] - grow, q[1] - grow, Math.max(0, q[2] - q[0] + 2 * grow), Math.max(0, q[3] - q[1] + 2 * grow));
      c.clip();
    };

    const punches: [Quad, number, number][] = [];
    const wires: [Quad, number, number, number][] = [];
    const quadPath = (c: CanvasRenderingContext2D, q: Quad) => {
      c.beginPath();
      c.moveTo(q[0][0], q[0][1]);
      c.lineTo(q[1][0], q[1][1]);
      c.lineTo(q[2][0], q[2][1]);
      c.lineTo(q[3][0], q[3][1]);
      c.closePath();
    };
    const corner = (wall: number, a: number, z: number): [number, number] => {
      const w = wallPoint(wall, a, z);
      const s = proj(w[0], w[1], w[2]);
      return [s[0], s[1]];
    };
    const wiresFront = clamp((asm - 0.06) / 0.6);
    const fillFront = clamp((asm - 0.34) / 0.66);

    for (let k = segments; k >= 0; k--) {
      const zA = near - (k + 1) * TUBE.ring + ringPhase;
      const zB = zA + TUBE.ring;
      if (zB < farZ) continue;
      const z0 = Math.max(zA, farZ);
      const z1 = Math.min(zB, near);
      if (z1 <= z0) continue;
      const zm = (z0 + z1) / 2;
      const nearFade = zm > 0.15 * f ? clamp(1 - (zm - 0.15 * f) / (near - 0.15 * f)) : 1;
      if (nearFade < 0.01) continue;
      g.save();
      clipTo(g, k, 9 * dpr);
      const depthK = clamp(1 - (zm - farZ) / (0.7 * span));
      const wireK = depthK ** 2.2 * (0.3 + 0.7 * asmEase);
      const paleK = depthK ** 3.6 * asmEase;
      const worldA = zA + this.camZ;
      const worldB = zB + this.camZ;
      const te = clamp((Math.log(f - zm) - logNear) / logSpan);
      for (let wall = 0; wall < 4; wall++) {
        const side = wall >= 2;
        const cells = side ? TUBE.cellsY : TUBE.cellsX;
        const from = side ? -H : -W;
        const step = (side ? 2 * H : 2 * W) / cells;
        for (let c = 0; c < cells; c++) {
          const a0 = from + c * step;
          const a1 = a0 + step;
          const mid = wallPoint(wall, (a0 + a1) / 2, 0);
          const shade = clamp(0.42 + (0.5 * (1 - mid[0] / W)) / 2 - (mid[1] / H) * 0.12, 0.3, 1);
          const q: Quad = [corner(wall, a0, z0), corner(wall, a1, z0), corner(wall, a1, z1), corner(wall, a0, z1)];
          let minX = q[0][0], maxX = minX, minY = q[0][1], maxY = minY;
          for (let v = 1; v < 4; v++) {
            const [x, y] = q[v];
            if (x < minX) minX = x;
            else if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            else if (y > maxY) maxY = y;
          }
          if (maxX < 0 || minX > cw || maxY < 0 || minY > ch) continue;

          let cA: RGB, cB: RGB, gA: [number, number], gB: [number, number];
          if (side) {
            const along = (worldA + worldB) / 2;
            cA = this.colour(flowField(around(wall, a0), along, seconds));
            cB = this.colour(flowField(around(wall, a1), along, seconds));
            gA = [(q[0][0] + q[3][0]) / 2, (q[0][1] + q[3][1]) / 2];
            gB = [(q[1][0] + q[2][0]) / 2, (q[1][1] + q[2][1]) / 2];
          } else {
            const at = around(wall, (a0 + a1) / 2);
            cA = this.colour(flowField(at, worldA, seconds));
            cB = this.colour(flowField(at, worldB, seconds));
            gA = [(q[0][0] + q[1][0]) / 2, (q[0][1] + q[1][1]) / 2];
            gB = [(q[2][0] + q[3][0]) / 2, (q[2][1] + q[3][1]) / 2];
          }
          const heat = wireK * shade;
          const lum = 0.45 + 0.55 * shade;
          const toHot = Math.max(0.75 * heat, te ** 2.2 * asmEase * 0.9 * lum);
          const toPale = Math.max(paleK * lum, te ** 6.5 * asmEase * (0.7 + 0.3 * shade));
          cA = mix(mix(cA, this.pal.hot, toHot), this.pal.pale, toPale);
          cB = mix(mix(cB, this.pal.hot, toHot), this.pal.pale, toPale);

          const scatter = ((((11 * c + 17 * wall + 3 * Math.floor(worldA / TUBE.ring)) % 13) + 13) % 13) / 13;
          const frontNow = 1.3 * wiresFront;
          const wireOn = smooth(clamp((frontNow - te) / 0.3));
          const scan = asm < 1 ? Math.exp(-(((te - (frontNow - 0.15)) / 0.09) ** 2)) * (1 - wiresFront * wiresFront) : 0;
          const fillOn = smooth(clamp((1.45 * fillFront - te) / 0.45));
          const threshold = 1 - te + 0.16 * scatter;
          const landK = land * 1.52;
          const punch = smooth(clamp((landK - threshold) / 0.2));
          const wireGone = smooth(clamp((landK - threshold - 0.16) / 0.2));
          const fillA = fillOn * (1 - punch);
          if (fillA > 0.004) {
            const grad = g.createLinearGradient(gA[0], gA[1], gB[0], gB[1]);
            grad.addColorStop(0, rgba(cA, nearFade * fillA));
            grad.addColorStop(1, rgba(cB, nearFade * fillA));
            g.fillStyle = grad;
            quadPath(g, q);
            g.fill();
          }
          if (punch > 0.004) punches.push([q, punch, k]);
          wires.push([q, nearFade * (0.28 + 0.5 * heat + 0.6 * scan) * wireOn * (1 - wireGone), scan, k]);
        }
      }
      g.restore();
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (asm > 0 || st.landAt > 0) {
      ctx.drawImage(glass, 0, 0, cw, ch);
      try {
        ctx.filter = `blur(${(TUNING.glassBlur * scale * dpr).toFixed(1)}px)`;
      } catch {
        // Canvas filters are missing in older Safari; the panels are simply drawn without the bloom.
      }
      ctx.drawImage(glass, 0, 0, cw, ch);
      ctx.filter = "none";
    }

    if (punches.length) {
      ctx.globalCompositeOperation = "destination-out";
      ctx.lineWidth = 1.6 * dpr;
      ctx.lineJoin = "round";
      let clipped = -1;
      for (const [q, k, seg] of punches) {
        if (seg !== clipped) {
          if (clipped >= 0) ctx.restore();
          clipped = seg;
          ctx.save();
          clipTo(ctx, seg);
        }
        ctx.globalAlpha = k;
        quadPath(ctx, q);
        ctx.fill();
        ctx.stroke();
      }
      if (clipped >= 0) ctx.restore();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    }

    ctx.lineWidth = Math.max(0.8, 0.7 * dpr);
    const wireBase = mix(this.pal.wire, [255, 255, 255], this.palMix);
    let clipped = -1;
    for (const [q, alpha, scan, seg] of wires) {
      if (seg !== clipped) {
        if (clipped >= 0) ctx.restore();
        clipped = seg;
        ctx.save();
        clipTo(ctx, seg);
      }
      ctx.strokeStyle = rgba(scan > 0.01 ? mix(wireBase, [255, 255, 255], scan) : wireBase, Math.min(1, alpha * (1 - 0.35 * this.palMix)));
      quadPath(ctx, q);
      ctx.stroke();
    }
    if (clipped >= 0) ctx.restore();

    for (const s of this.stars) {
      s.z += speed * dt;
      if (s.z > 0.82 * f) {
        if (st.done) continue;
        this.respawn(s, false);
      }
      if (s.z < farZ) continue;
      const p = proj(0.9 * s.x, 0.9 * s.y, s.z);
      const k = p[2];
      if (k <= 0 || k > 60) continue;
      const fade = s.z > 0.3 * f ? clamp(1 - (s.z - 0.3 * f) / (0.52 * f)) : 1;
      const sharp = Math.min(s.r * k, 4) * scale * dpr;
      const rad = sharp + 0.8 * Tunnel.blurRadius(s.z) * scale * dpr;
      const alpha = 0.8 * fade * Math.min(1, (sharp * sharp + 0.5) / (rad * rad)) * clamp((s.z - farZ) / 600);
      if (alpha < 0.01) continue;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.arc(p[0], p[1], rad, 0, 6.2832);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    const afterglow = asmEase * (1 - smooth(clamp((land - 0.35) / 0.65)));
    const afterIn = exiting ? smooth(clamp((now - st.exitAt - 1000 * TUNING.glowDelay) / 400)) : 0;
    if (afterglow * afterIn > 0.004) {
      const R = 2.3 * big + 170 * dpr;
      const [e0, e1, e2, e3] = this.pal.exitGlow;
      const eg = ctx.createRadialGradient(gx, gy, 0, gx, gy, R);
      eg.addColorStop(0, rgba(e0, 0.78 * afterglow));
      eg.addColorStop(clamp((0.42 * big) / R, 0.05, 0.5), rgba(e1, 0.62 * afterglow));
      eg.addColorStop(clamp((0.9 * big) / R, 0.12, 0.7), rgba(e2, 0.24 * afterglow));
      eg.addColorStop(1, rgba(e3, 0));
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, Math.max(0, clipRight - dpr), ch);
      ctx.clip();
      ctx.globalAlpha = afterIn;
      ctx.fillStyle = eg;
      ctx.fillRect(0, 0, cw, ch);
      ctx.restore();
      ctx.globalAlpha = 1;
    }
  }
}
