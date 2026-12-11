/**
 * Renders the pixel-art application icon to PNG files for the extension
 * manifest and the assets folder. No image libraries: a minimal PNG encoder
 * using node:zlib. Run with `pnpm icons` (Node >= 22.18, native type stripping).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { PALETTE, PIXEL_ART } from '../packages/ui-retro/src/icons/pixel-art.ts';

const ROOT = join(import.meta.dirname, '..');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

export function renderPng(rows: readonly string[], scale: number): Buffer {
  const h = rows.length;
  const w = rows[0]!.length;
  const W = w * scale;
  const H = h * scale;
  const raw = Buffer.alloc(H * (1 + W * 4));
  let o = 0;
  for (let y = 0; y < H; y++) {
    raw[o++] = 0;
    const row = rows[Math.floor(y / scale)]!;
    for (let x = 0; x < W; x++) {
      const ch = row[Math.floor(x / scale)]!;
      const hex = PALETTE[ch];
      if (hex) {
        raw[o++] = parseInt(hex.slice(1, 3), 16);
        raw[o++] = parseInt(hex.slice(3, 5), 16);
        raw[o++] = parseInt(hex.slice(5, 7), 16);
        raw[o++] = 255;
      } else {
        raw[o++] = 0;
        raw[o++] = 0;
        raw[o++] = 0;
        raw[o++] = 0;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', new Uint8Array())]);
}

/** Toolbar sizes use the hand-tuned 16px art; larger sizes scale the 32px art by whole pixels. */
export const ICON_SIZES: { size: number; art: string; scale: number }[] = [
  { size: 16, art: 'app16', scale: 1 },
  { size: 32, art: 'app', scale: 1 },
  { size: 48, art: 'app16', scale: 3 },
  { size: 64, art: 'app', scale: 2 },
  { size: 96, art: 'app', scale: 3 },
  { size: 128, art: 'app', scale: 4 },
];

export function generateIcons(outDirs: string[]): string[] {
  const written: string[] = [];
  for (const dir of outDirs) mkdirSync(dir, { recursive: true });
  for (const { size, art, scale } of ICON_SIZES) {
    const png = renderPng(PIXEL_ART[art]!, scale);
    for (const dir of outDirs) {
      const p = join(dir, `icon-${size}.png`);
      writeFileSync(p, png);
      written.push(p);
    }
  }
  return written;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = generateIcons([join(ROOT, 'apps/firefox-extension/public/icons'), join(ROOT, 'assets/icons')]);
  console.log(`Wrote ${files.length} icon files.`);
}
