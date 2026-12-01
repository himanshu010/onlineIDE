/**
 * A wireframe torus on a 2D canvas, with a solid band sweeping round it like a loading arc. The
 * band's lit faces carry white specks picked by an 8x8 ordered-dither matrix against a moving
 * field; the pointer tilts the torus by proximity. Geometry is on a 640x540 stage; see
 * docs/redesign/slash-docs-study.md.
 */

export const STAGE_W = 640;
export const STAGE_H = 540;

const R = 176; // major radius
const r = 66; // tube radius
const AROUND = 84; // segments round the ring; every third carries a ring line
const TUBE = 42; // segments round the tube; every third carries a lengthwise line
const CAMERA = 3600;
const TILT = (-64 * Math.PI) / 180;
const ROLL = (28 * Math.PI) / 180;
const BAND_OFFSET = (12 * Math.PI) / 180;
const MIN_ARC = (5 * Math.PI) / 180;
const GROW = 2.4; // s for the head to go round
const LAG = 1.1; // s the tail starts after the head
const REST = 0.3;
const SPIN = 0.14; // rad/s
const POINTER = 0.18; // rad of tilt at full proximity
const WOBBLE = 1;
const SPECK_CELL = 3.6; // px between specks
const SPECK = 1.5;
const SPECK_DENSITY = 0.85;
const SPECK_CONTRAST = 2.2;
const SHADE = 0.12;
const LIGHT: [number, number, number] = [-0.5, -0.66, -0.56];
const LINE_WIDTH = 0.8;
const TAU = Math.PI * 2;
const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];

type RGB = [number, number, number];
export type TorusColours = { band: RGB; back: RGB; bandShade: RGB; backShade: RGB; line: string; speck: string };
type P3 = [number, number, number];
type Quad = { A: P3; B: P3; C: P3; D: P3; z: number; ring: boolean; line: boolean; band: boolean; front: boolean; face: number; lam: number; a0: number; a1: number; j: number };

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const wrap = (a: number) => {
  const m = a % TAU;
  return m < 0 ? m + TAU : m;
};
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** Smoother-step, blended 70 % into linear, over `span` seconds. */
const sweepEase = (t: number, span: number) => {
  const x = clamp(t / span, 0, 1);
  return x + (x * x * x * (x * (6 * x - 15) + 10) - x) * 0.7;
};

const tubeCos = Array.from({ length: TUBE }, (_, k) => Math.cos((k * TAU) / TUBE));
const tubeSin = Array.from({ length: TUBE }, (_, k) => Math.sin((k * TAU) / TUBE));
const SPECKS_AROUND = Math.max(8, Math.round((TAU * R) / SPECK_CELL));
const SPECKS_TUBE = Math.max(8, Math.round((TAU * r) / SPECK_CELL));
const SPECK_A = TAU / SPECKS_AROUND;
const SPECK_T = TAU / SPECKS_TUBE;

/** The canvas's box on the page (CSS px) and the display's pixel ratio; the host measures them. */
export type TorusBox = { left: number; top: number; width: number; height: number; dpr: number };

export function createTorus(canvas: HTMLCanvasElement | OffscreenCanvas, colours: () => TorusColours, initial: TorusBox) {
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D | null;
  if (!ctx) return null;
  let box = initial;
  let sized = false;
  let scale = 1;
  let spin = 0;
  let rot = { cx: 1, sx: 0, cy: 1, sy: 0 };
  let rollC = 1;
  let rollS = 0;
  const tilt = { x: 0, y: 0, z: 0 };
  const aim = { x: 0, y: 0, z: 0 };
  const pointer = { x: -1e5, y: -1e5 };
  const t0 = performance.now();
  let last = t0;

  const rotate = (x: number, y: number, z: number, out: P3) => {
    const yy = y * rot.cx - z * rot.sx;
    const zz = y * rot.sx + z * rot.cx;
    out[0] = x * rot.cy + zz * rot.sy;
    out[1] = yy;
    out[2] = -x * rot.sy + zz * rot.cy;
    return out;
  };
  const tmp: P3 = [0, 0, 0];
  const nrm: P3 = [0, 0, 0];
  const project = (x: number, y: number, z: number): P3 => {
    rotate(x, y, z, tmp);
    const k = CAMERA / (CAMERA + tmp[2]);
    const px = tmp[0] * k;
    const py = tmp[1] * k;
    return [320 + px * rollC - py * rollS, 262 + px * rollS + py * rollC, tmp[2]];
  };

  /** Arc length and start offset of the band at time t. */
  const band = (t: number): [number, number] => {
    const n = t % (GROW + LAG + REST);
    const head = sweepEase(n, GROW) * TAU;
    let tail = sweepEase(n - LAG, GROW) * TAU;
    const len = Math.max(MIN_ARC, head - tail);
    if (tail + len > TAU) tail = TAU - len;
    return [len, tail];
  };

  const light = (q: Quad, j: number, cm: number, sm: number) => {
    const phi = ((j + 0.5) * TAU) / TUBE;
    const cp = Math.cos(phi);
    const sp = Math.sin(phi);
    rotate(cp * cm, cp * sm, sp, nrm);
    const ring = R + r * cp;
    rotate(ring * cm, ring * sm, r * sp, tmp);
    q.front = nrm[0] * tmp[0] + nrm[1] * tmp[1] + nrm[2] * (tmp[2] + CAMERA) < 0;
    q.face = Math.abs(nrm[2]);
    const v = -(nrm[0] * LIGHT[0] + nrm[1] * LIGHT[1] + nrm[2] * LIGHT[2]) * (q.front ? 1 : -1);
    q.lam = v > 0 ? v : 0;
  };

  function draw(seconds: number, still: boolean) {
    const c = colours();
    const wob = still ? 0 : WOBBLE;
    const ax = TILT + tilt.x + 0.03 * Math.sin(0.45 * seconds) * wob;
    const ay = tilt.y + 0.045 * Math.sin(0.3 * seconds) * wob;
    rot = { cx: Math.cos(ax), sx: Math.sin(ax), cy: Math.cos(ay), sy: Math.sin(ay) };
    rollC = Math.cos(ROLL + tilt.z);
    rollS = Math.sin(ROLL + tilt.z);

    const [len, offset] = still ? [Math.max(MIN_ARC, (60 * Math.PI) / 180), 0] : band(seconds);
    const start = wrap(BAND_OFFSET + spin + offset);
    const arc = clamp(len, 0.02, TAU - 1e-4);
    const angles: { a: number; ring: boolean }[] = [];
    for (let k = 0; k < AROUND; k++) angles.push({ a: wrap((k * TAU) / AROUND + spin), ring: k % 3 === 0 });
    angles.push({ a: start, ring: true }, { a: wrap(start + arc), ring: true });
    angles.sort((p, q) => p.a - q.a);

    let zMin = 1e9;
    let zMax = -1e9;
    const pts = angles.map(({ a }) => {
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      return tubeCos.map((tc, j) => {
        const w = R + r * tc;
        const p = project(w * ca, w * sa, r * tubeSin[j]);
        if (p[2] < zMin) zMin = p[2];
        if (p[2] > zMax) zMax = p[2];
        return p;
      });
    });
    const zSpan = Math.max(1e-6, zMax - zMin);

    const quads: Quad[] = [];
    for (let k = 0; k < angles.length; k++) {
      const k2 = (k + 1) % angles.length;
      const a0 = angles[k].a;
      let a1 = angles[k2].a;
      if (k2 === 0) a1 += TAU;
      if (a1 - a0 < 1e-5) continue;
      const mid = a0 + (a1 - a0) / 2;
      const inBand = wrap(mid - start) <= arc;
      const cm = Math.cos(mid);
      const sm = Math.sin(mid);
      for (let j = 0; j < TUBE; j++) {
        const lengthwise = j % 3 === 0;
        if (!inBand && !angles[k].ring && !lengthwise) continue;
        const j2 = (j + 1) % TUBE;
        const q: Quad = {
          A: pts[k][j], B: pts[k2][j], C: pts[k2][j2], D: pts[k][j2],
          z: (pts[k][j][2] + pts[k2][j][2] + pts[k2][j2][2] + pts[k][j2][2]) / 4,
          ring: angles[k].ring, line: lengthwise, band: inBand, front: false, face: 0, lam: 0, a0, a1, j,
        };
        if (inBand) light(q, j, cm, sm);
        quads.push(q);
      }
    }
    quads.sort((p, q) => q.z - p.z);

    ctx!.setTransform(scale, 0, 0, scale, 0, 0);
    ctx!.clearRect(0, 0, STAGE_W, STAGE_H);
    ctx!.lineJoin = "round";
    ctx!.lineCap = "round";
    // Plain wires are batched into four depth bands, nearer ones darker, and flushed before each band face.
    let paths = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
    const used = [false, false, false, false];
    let pending = false;
    const alphaFor = (b: number) => 1 - (0.3 * (b + 0.5)) / 4;
    const bucket = (p: P3, q: P3) => Math.min(3, Math.floor((((p[2] + q[2]) / 2 - zMin) / zSpan) * 4));
    const flush = () => {
      if (!pending) return;
      ctx!.strokeStyle = c.line;
      ctx!.lineWidth = LINE_WIDTH;
      for (let b = 0; b < 4; b++) {
        if (!used[b]) continue;
        ctx!.globalAlpha = alphaFor(b);
        ctx!.stroke(paths[b]);
        paths[b] = new Path2D();
        used[b] = false;
      }
      ctx!.globalAlpha = 1;
      pending = false;
    };
    const queue = (p: P3, q: P3) => {
      const b = bucket(p, q);
      paths[b].moveTo(p[0], p[1]);
      paths[b].lineTo(q[0], q[1]);
      used[b] = true;
      pending = true;
    };
    const stroke = (p: P3, q: P3) => {
      ctx!.globalAlpha = alphaFor(bucket(p, q));
      ctx!.beginPath();
      ctx!.moveTo(p[0], p[1]);
      ctx!.lineTo(q[0], q[1]);
      ctx!.stroke();
    };
    const time = seconds;

    for (const q of quads) {
      if (!q.band) {
        if (q.ring) queue(q.A, q.D);
        if (q.line) queue(q.A, q.B);
        continue;
      }
      flush();
      let col = q.front ? c.band : c.back;
      col = mix(col, q.front ? c.bandShade : c.backShade, SHADE * (1 - q.lam) * 0.85);
      const fill = `rgb(${Math.round(col[0])},${Math.round(col[1])},${Math.round(col[2])})`;
      ctx!.fillStyle = fill;
      ctx!.strokeStyle = fill;
      ctx!.lineWidth = 0.7;
      ctx!.globalAlpha = 1;
      ctx!.beginPath();
      ctx!.moveTo(q.A[0], q.A[1]);
      ctx!.lineTo(q.B[0], q.B[1]);
      ctx!.lineTo(q.C[0], q.C[1]);
      ctx!.lineTo(q.D[0], q.D[1]);
      ctx!.closePath();
      ctx!.fill();
      ctx!.stroke();
      if (q.front) specks(q, time);
      ctx!.strokeStyle = c.line;
      ctx!.lineWidth = LINE_WIDTH;
      if (q.ring) stroke(q.A, q.D);
      if (q.line) stroke(q.A, q.B);
      ctx!.globalAlpha = 1;
    }
    flush();
    paths = [];

    function specks(q: Quad, t: number) {
      const u0 = q.a0 - spin;
      const u1 = q.a1 - spin;
      const du = q.a1 - q.a0;
      const p0 = Math.ceil(u0 / SPECK_A);
      const p1 = Math.ceil(u1 / SPECK_A) - 1;
      const v0 = (q.j * TAU) / TUBE;
      const v1 = ((q.j + 1) * TAU) / TUBE;
      const dv = v1 - v0;
      const s0 = Math.ceil(v0 / SPECK_T);
      const s1 = Math.ceil(v1 / SPECK_T) - 1;
      if (p1 < p0 || s1 < s0) return;
      const half = SPECK / 2;
      const strength = SPECK_DENSITY * (0.3 + 0.7 * q.face);
      let any = false;
      ctx!.beginPath();
      for (let p = p0; p <= p1; p++) {
        const u = p * SPECK_A;
        const fu = (u + spin - q.a0) / du;
        const iu = ((p % SPECKS_AROUND) + SPECKS_AROUND) % SPECKS_AROUND;
        const ex = q.A[0] + (q.B[0] - q.A[0]) * fu;
        const ey = q.A[1] + (q.B[1] - q.A[1]) * fu;
        const fx = q.D[0] + (q.C[0] - q.D[0]) * fu;
        const fy = q.D[1] + (q.C[1] - q.D[1]) * fu;
        for (let s = s0; s <= s1; s++) {
          const v = s * SPECK_T;
          const fv = (v - v0) / dv;
          const iv = ((s % SPECKS_TUBE) + SPECKS_TUBE) % SPECKS_TUBE;
          let field = 0.5 + 0.32 * Math.sin(2 * u + v + 1.7 * t) + 0.22 * Math.sin(4 * u - 2 * v - 1.15 * t + 2) + 0.12 * Math.sin(u + 4 * v + 0.8 * t + 4);
          field = (field - 0.5) * SPECK_CONTRAST + 0.5;
          if (field <= 0) continue;
          if (field > 1) field = 1;
          if ((BAYER[(iu % 8) * 8 + (iv % 8)] + 0.5) / 64 < field * strength) {
            ctx!.rect(ex + (fx - ex) * fv - half, ey + (fy - ey) * fv - half, SPECK, SPECK);
            any = true;
          }
        }
      }
      if (any) {
        ctx!.fillStyle = c.speck;
        ctx!.fill();
      }
    }
  }

  return {
    /** New box: resizes the backing store when its width or the pixel ratio changed. */
    setBox(next: TorusBox, still: boolean) {
      const resized = !sized || next.width !== box.width || next.dpr !== box.dpr;
      box = next;
      if (!resized) return;
      sized = true;
      scale = Math.min(3, (box.dpr || 1) * (box.width / STAGE_W || 1));
      canvas.width = Math.round(STAGE_W * scale);
      canvas.height = Math.round(STAGE_H * scale);
      draw(still ? 0 : (performance.now() - t0) / 1000, still);
    },
    drawStill() {
      draw(0, true);
    },
    frame(now: number) {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      const rect = box;
      if (rect.width) {
        const dx = pointer.x - (rect.left + rect.width / 2);
        const dy = pointer.y - (rect.top + rect.height / 2);
        const reach = 2.6 * Math.max(rect.width, rect.height);
        const dist = Math.hypot(dx, dy);
        let k = Math.max(0, 1 - dist / reach);
        k = k * k * (3 - 2 * k);
        const ux = dist > 1 ? dx / dist : 0;
        const uy = dist > 1 ? dy / dist : 0;
        aim.x = -uy * k * POINTER;
        aim.y = ux * k * POINTER;
        aim.z = ux * uy * k * POINTER * 0.76;
      }
      const ease = 1 - Math.exp(-6 * dt);
      tilt.x += (aim.x - tilt.x) * ease;
      tilt.y += (aim.y - tilt.y) * ease;
      tilt.z += (aim.z - tilt.z) * ease;
      spin += dt * SPIN;
      draw((now - t0) / 1000, false);
    },
    setPointer(x: number, y: number) {
      pointer.x = x;
      pointer.y = y;
    },
    clearPointer() {
      pointer.x = -1e5;
      pointer.y = -1e5;
    },
  };
}
