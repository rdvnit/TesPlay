export function logoGradient(data: ArrayLike<number>): string {
  const bins = new Array<number>(24).fill(0);
  let solid = 0, dark = 0, light = 0, colour = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    solid++;
    const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
    const max = Math.max(r, g, b), chroma = max - Math.min(r, g, b), luma = 0.2126 * r * r + 0.7152 * g * g + 0.0722 * b * b;
    if (luma < 0.06) dark++; else if (luma > 0.5) light++;
    if (chroma < 0.12) continue;
    const hue = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
    bins[Math.floor(hue * 4) % 24] += chroma;
    colour += chroma;
  }
  if (!solid) return '';
  const near = (bin: number) => bins[(bin + 23) % 24] + 2 * bins[bin] + bins[(bin + 1) % 24];
  const hue = bins.reduce((best, _, bin) => near(bin) > near(best) ? bin : best, 0) * 15 + 7;
  const amount = Math.min(1, colour / solid * 5);
  const unreadable = solid < data.length / 4 * 0.85 && dark > solid * 0.25 && dark > light;
  const [from, to, soft, strong] = unreadable ? [42, 32, 14, 42] : [11, 10, 14, 58];
  return `linear-gradient(60deg, hsl(${hue} ${Math.round(soft * amount)}% ${from}%), hsl(${hue} ${Math.round(strong * amount)}% ${to}%))`;
}

const gradients = new Map<string, string>();

export function tintTile(image: HTMLImageElement) {
  const { src } = image;
  let gradient = gradients.get(src);
  if (gradient === undefined) {
    gradient = '';
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 48; canvas.height = 32;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (context) {
        context.drawImage(image, 0, 0, 48, 32);
        gradient = logoGradient(context.getImageData(0, 0, 48, 32).data);
      }
    } catch {}
    gradients.set(src, gradient);
  }
  if (gradient) image.parentElement?.style.setProperty('--logo-gradient', gradient);
  else image.parentElement?.style.removeProperty('--logo-gradient');
}
