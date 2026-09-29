import type { NativeImage } from "electron";

/**
 * 16x16 BGRA circle in the brand blue, used until a real icon asset exists.
 * An empty image makes the Windows tray icon invisible, which strands a
 * window hidden by close, so the icon is drawn instead.
 */
export function trayIcon(nativeImage: {
  createFromBitmap(
    buffer: Buffer,
    options: { width: number; height: number },
  ): NativeImage;
}): NativeImage {
  const size = 16;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1)
    for (let x = 0; x < size; x += 1) {
      const dx = x - 7.5;
      const dy = y - 7.5;
      if (dx * dx + dy * dy > 56) continue;
      const offset = (y * size + x) * 4;
      pixels[offset] = 0xd8; // B
      pixels[offset + 1] = 0x7a; // G
      pixels[offset + 2] = 0x1e; // R
      pixels[offset + 3] = 0xff; // A
    }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size });
}
