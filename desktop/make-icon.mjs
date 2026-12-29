// Gera desktop/audiomancer.ico (icone do exe e do atalho): quadrado arredondado
// azul-escuro com a nota musical verde-menta da marca do Audiomancer (o mesmo
// desenho do favicon), nas resolucoes 16-256 px. Sem dependencias.
// Uso: node desktop/make-icon.mjs
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, 'audiomancer.ico');
const SIZES = [16, 24, 32, 48, 64, 128, 256];
const SAMPLES = 4;

// Marca no grid 24x24 (o mesmo path do favicon em viewBox 0 0 100 100, *0.24).
const NOTE_CX = 7.92;
const NOTE_CY = 15.96;
const NOTE_R = 2.16;
const STEM = [
  [8.64, 6.72],
  [16.32, 5.04],
  [16.32, 7.68],
  [11.04, 9.36],
  [11.04, 15.84],
  [8.64, 15.84],
];

const clamp01 = (n) => Math.min(1, Math.max(0, n));
const mix = (a, b, t) => a + (b - a) * t;

function insideRoundedRect(x, y, left, top, right, bottom, radius) {
  const cx = Math.min(Math.max(x, left + radius), right - radius);
  const cy = Math.min(Math.max(y, top + radius), bottom - radius);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const l2 = vx * vx + vy * vy || 1;
  const t = clamp01(((px - ax) * vx + (py - ay) * vy) / l2);
  const dx = px - (ax + vx * t);
  const dy = py - (ay + vy * t);
  return Math.hypot(dx, dy);
}

function insidePoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const yi = pts[i][1];
    const xj = pts[j][0];
    const yj = pts[j][1];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Distancia com sinal ate a nota (negativo dentro). */
function noteDist(gx, gy) {
  const circle = Math.hypot(gx - NOTE_CX, gy - NOTE_CY) - NOTE_R;
  let poly = insidePoly(gx, gy, STEM) ? 0 : Infinity;
  if (poly !== 0) {
    for (let i = 0; i < STEM.length; i++) {
      const a = STEM[i];
      const b = STEM[(i + 1) % STEM.length];
      poly = Math.min(poly, distToSegment(gx, gy, a[0], a[1], b[0], b[1]));
    }
  }
  return Math.min(circle, poly);
}

/** Retorna [r,g,b] ou null fora do quadrado arredondado. */
function sample(x, y) {
  const gx = x * 24;
  const gy = y * 24;
  const margin = 0.7;
  if (!insideRoundedRect(gx, gy, margin, margin, 24 - margin, 24 - margin, 5.2)) return null;

  // fundo: gradiente azul-noite + leve brilho roxo no canto inferior direito
  const t = clamp01((gy - margin) / (24 - margin * 2));
  let r = mix(15, 5, t);
  let g = mix(23, 8, t);
  let b = mix(48, 19, t);
  const glowPurple = clamp01(1 - Math.hypot(gx - 18, gy - 19) / 11) * 0.22;
  r = mix(r, 96, glowPurple);
  g = mix(g, 46, glowPurple);
  b = mix(b, 170, glowPurple);

  const d = noteDist(gx, gy);
  if (d > 0) {
    // halo menta suave em volta da nota
    const halo = clamp01(1 - d / 1.5) * 0.3;
    if (halo > 0) {
      r = mix(r, 125, halo);
      g = mix(g, 240, halo);
      b = mix(b, 185, halo);
    }
  } else {
    // nota: gradiente menta claro -> verde
    const nt = clamp01((gy - 5) / 12);
    r = mix(176, 104, nt);
    g = mix(255, 238, nt);
    b = mix(214, 176, nt);
  }
  return [Math.round(r), Math.round(g), Math.round(b)];
}

function render(size) {
  const pixels = Buffer.alloc(size * size * 4); // BGRA de baixo para cima
  const step = 1 / (size * SAMPLES);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let hits = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const x = (px * SAMPLES + sx + 0.5) * step;
          const y = (py * SAMPLES + sy + 0.5) * step;
          const c = sample(x, y);
          if (!c) continue;
          r += c[0];
          g += c[1];
          b += c[2];
          hits += 1;
        }
      }
      const total = SAMPLES * SAMPLES;
      const row = size - 1 - py; // BMP e guardado de baixo para cima
      const off = (row * size + px) * 4;
      if (hits === 0) continue;
      pixels[off] = Math.round(b / hits);
      pixels[off + 1] = Math.round(g / hits);
      pixels[off + 2] = Math.round(r / hits);
      pixels[off + 3] = Math.round((hits / total) * 255);
    }
  }
  return pixels;
}

function bmpEntry(size) {
  const xor = render(size);
  const maskStride = Math.ceil(size / 32) * 4;
  const andMask = Buffer.alloc(maskStride * size, 0);
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16);
  header.writeUInt32LE(xor.length + andMask.length, 20);
  return Buffer.concat([header, xor, andMask]);
}

const images = SIZES.map((size) => ({ size, data: bmpEntry(size) }));
const dir = Buffer.alloc(6 + images.length * 16);
dir.writeUInt16LE(0, 0);
dir.writeUInt16LE(1, 2);
dir.writeUInt16LE(images.length, 4);
let offset = dir.length;
images.forEach(({ size, data }, i) => {
  const at = 6 + i * 16;
  dir.writeUInt8(size >= 256 ? 0 : size, at);
  dir.writeUInt8(size >= 256 ? 0 : size, at + 1);
  dir.writeUInt8(0, at + 2);
  dir.writeUInt8(0, at + 3);
  dir.writeUInt16LE(1, at + 4);
  dir.writeUInt16LE(32, at + 6);
  dir.writeUInt32LE(data.length, at + 8);
  dir.writeUInt32LE(offset, at + 12);
  offset += data.length;
});
writeFileSync(OUT, Buffer.concat([dir, ...images.map((image) => image.data)]));
console.log(`Icone gerado: ${OUT} (${SIZES.join(', ')} px)`);
