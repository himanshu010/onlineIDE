/** The loader's stage: 1440 wide on desktop, 360 on phones, scaled to fit the viewport. */
export const STAGE = { desktopW: 1440, phoneW: 360, phoneView: 720, phoneMax: 768 } as const;

export function layoutFor({ width, height }: { width: number; height: number }) {
  const phone = width <= STAGE.phoneMax;
  const fit = width / (phone ? STAGE.phoneW : STAGE.desktopW);
  return { phone, fit, frameHeight: height / fit };
}
