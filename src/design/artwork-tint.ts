import { useEffect, useState } from 'react';
import { tintFromAverage } from './theme';

export function useArtworkTint(src?: string): string | undefined {
  const [tint, setTint] = useState<{ src: string; value: string }>();
  useEffect(() => {
    if (!src) return;
    let live = true;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 16;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) return;
        context.drawImage(img, 0, 0, 16, 16);
        const data = context.getImageData(0, 0, 16, 16).data;
        let r = 0, g = 0, b = 0;
        for (let i = 0; i < data.length; i += 4) { r += data[i]; g += data[i + 1]; b += data[i + 2]; }
        const n = data.length / 4;
        if (live) setTint({ src, value: tintFromAverage(r / n, g / n, b / n) });
      } catch {}
    };
    img.src = src;
    return () => { live = false; };
  }, [src]);
  return tint && tint.src === src ? tint.value : undefined;
}
