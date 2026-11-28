// Draws FridgeFit's app icons (a white leaf on the app's green) as PNGs, with no image libraries:
// pixels are computed directly and encoded with Node's built-in zlib.
//   node scripts/make-icons.js   → public/icons/icon-192.png, icon-512.png, apple-touch-icon.png (180)
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GREEN = [47, 107, 58];
const WHITE = [255, 255, 255];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

// Coverage (0..1) of the leaf at a point in unit coordinates, centered at 0,0
function leaf(x, y) {
  // Rotate 45° so the leaf points up-right
  const a = Math.PI / 4;   // leaf points up-right, stem bottom-left
  const u = x * Math.cos(a) - y * Math.sin(a);
  const v = x * Math.sin(a) + y * Math.cos(a);
  // Leaf body: a pointed ellipse (lens shape)
  const L = 0.36, W = 0.2;
  const inside = Math.abs(v) <= W * (1 - (u / L) ** 2) && Math.abs(u) <= L;
  // Central vein and stem, drawn as green on the white leaf / white below it
  const vein = Math.abs(v) < 0.012 && u > -L * 0.95 && u < L * 0.8;
  const stem = Math.abs(v) < 0.016 && u <= -L && u > -L - 0.12;
  if (vein) return 0;
  return inside || stem ? 1 : 0;
}

function draw(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const S = 4; // supersampling for smooth edges
  for (let py = 0; py < size; py++) {
    raw[py * (size * 4 + 1)] = 0;
    for (let px = 0; px < size; px++) {
      let cover = 0;
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        const x = (px + (sx + 0.5) / S) / size - 0.5;
        const y = (py + (sy + 0.5) / S) / size - 0.5;
        cover += leaf(x, y);
      }
      cover /= S * S;
      const o = py * (size * 4 + 1) + 1 + px * 4;
      for (let c = 0; c < 3; c++) raw[o + c] = Math.round(GREEN[c] + (WHITE[c] - GREEN[c]) * cover);
      raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const out = path.join(root, "public", "icons");
fs.mkdirSync(out, { recursive: true });
for (const [name, size] of [["icon-192.png", 192], ["icon-512.png", 512], ["apple-touch-icon.png", 180]]) {
  fs.writeFileSync(path.join(out, name), draw(size));
  console.log(`public/icons/${name} (${size}×${size})`);
}
