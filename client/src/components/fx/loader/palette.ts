import type { TunnelPalette } from "./tunnel";

// Ramps on the site's blue (--glow-a, #3b82f6). Each stop takes that hue while keeping the relative
// luminance of the reference stop at the same position (within 4.1 %), so the tunnel's depth and
// lift are kept.
const early = [
  [0, [1, 2, 7]],
  [0.3, [1, 7, 24]],
  [0.55, [0, 25, 71]],
  [0.78, [1, 71, 171]],
  [1, [2, 97, 227]],
] as const;

const lift = [
  [0, [2, 90, 212]],
  [0.3, [58, 132, 253]],
  [0.55, [133, 179, 254]],
  [0.78, [198, 220, 254]],
  [1, [246, 249, 255]],
] as const;

export const lightPalette: TunnelPalette = {
  early,
  late: lift,
  hot: [2, 98, 229],
  pale: [229, 239, 255],
  wire: [156, 194, 254],
  haze: [
    [226, 237, 255],
    [62, 135, 253],
    [1, 62, 151],
  ],
  core: [
    [229, 239, 255],
    [122, 172, 253],
    [2, 98, 229],
  ],
  exitGlow: [
    [255, 255, 255],
    [244, 248, 255],
    [192, 216, 254],
    [95, 155, 253],
  ],
};

// The dark site is revealed through the dissolve, so the exit glow is a blue bloom fading to the
// page colour rather than a white one, which would show as a grey disc on near black.
export const darkPalette: TunnelPalette = {
  ...lightPalette,
  exitGlow: [
    [121, 172, 255],
    [47, 109, 210],
    [14, 41, 86],
    [5, 5, 6],
  ],
};
