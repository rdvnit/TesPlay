export function isTeslaBrowser(userAgent: string) {
  return /\b(?:Tesla|QtCarBrowser)\b/i.test(userAgent);
}

export function isTeslaRearScreen({
  userAgent,
  width,
  height,
  pixelRatio,
}: {
  userAgent: string;
  width: number;
  height: number;
  pixelRatio: number;
}) {
  const matches=(cssPixels:number,physicalPixels:number)=>
    Math.round(cssPixels*pixelRatio)===physicalPixels || cssPixels===Math.round(physicalPixels/pixelRatio);
  return isTeslaBrowser(userAgent) &&
    Number.isFinite(pixelRatio) && pixelRatio > 0 &&
    matches(width,1280) && (matches(height,720) || matches(height,800));
}
