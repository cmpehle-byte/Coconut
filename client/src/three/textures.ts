/**
 * Procedural canvas textures — polished wood, coconut husk, silk, gold —
 * so the game ships with zero image assets.
 */
import * as THREE from 'three';

function canvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return [c, c.getContext('2d')!];
}

function toTexture(c: HTMLCanvasElement, repeat = 1): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Dark polished wood with grain — the duelling table. */
export function woodTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(512);
  const grad = ctx.createLinearGradient(0, 0, 512, 512);
  grad.addColorStop(0, '#3a2415');
  grad.addColorStop(0.5, '#4a2e1a');
  grad.addColorStop(1, '#33200f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);
  // Grain rings
  for (let i = 0; i < 70; i++) {
    const y = Math.random() * 512;
    const alpha = 0.04 + Math.random() * 0.09;
    ctx.strokeStyle = Math.random() > 0.5 ? `rgba(20,10,4,${alpha})` : `rgba(120,75,40,${alpha})`;
    ctx.lineWidth = 1 + Math.random() * 3;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= 512; x += 32) {
      ctx.lineTo(x, y + Math.sin(x * 0.02 + i) * 6 + (Math.random() - 0.5) * 4);
    }
    ctx.stroke();
  }
  // Soft sheen
  const sheen = ctx.createRadialGradient(256, 256, 50, 256, 256, 360);
  sheen.addColorStop(0, 'rgba(255,210,140,0.08)');
  sheen.addColorStop(1, 'rgba(0,0,0,0.15)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, 512, 512);
  return toTexture(c, 2);
}

/** Rough coconut husk. */
export function coconutTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(256);
  ctx.fillStyle = '#5b3a21';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2200; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const l = 2 + Math.random() * 9;
    const a = Math.random() * Math.PI;
    const shade = Math.random();
    ctx.strokeStyle =
      shade < 0.4 ? 'rgba(35,20,9,0.5)' : shade < 0.8 ? 'rgba(110,75,42,0.4)' : 'rgba(160,118,72,0.35)';
    ctx.lineWidth = 0.6 + Math.random();
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    ctx.stroke();
  }
  return toTexture(c, 2);
}

export function coconutBumpMap(): THREE.CanvasTexture {
  const [c, ctx] = canvas(256);
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1600; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const v = Math.floor(Math.random() * 255);
    ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
    ctx.fillRect(x, y, 1 + Math.random() * 3, 1 + Math.random() * 3);
  }
  const tex = toTexture(c, 3);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/** Red silk with ornamental pattern — the play mat. */
export function silkTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(512);
  const grad = ctx.createRadialGradient(256, 256, 30, 256, 256, 380);
  grad.addColorStop(0, '#8e1f1f');
  grad.addColorStop(0.7, '#6e1414');
  grad.addColorStop(1, '#4d0d0d');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);
  // Ornamental lattice
  ctx.strokeStyle = 'rgba(220,170,90,0.16)';
  ctx.lineWidth = 1.4;
  const s = 64;
  for (let x = 0; x < 512 + s; x += s) {
    for (let y = 0; y < 512 + s; y += s) {
      ctx.beginPath();
      ctx.arc(x, y, s * 0.42, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x - s / 2, y);
      ctx.lineTo(x, y - s / 2);
      ctx.lineTo(x + s / 2, y);
      ctx.lineTo(x, y + s / 2);
      ctx.closePath();
      ctx.stroke();
    }
  }
  // Silk sheen streaks
  for (let i = 0; i < 24; i++) {
    ctx.strokeStyle = `rgba(255,200,160,${0.015 + Math.random() * 0.03})`;
    ctx.lineWidth = 6 + Math.random() * 18;
    const y = Math.random() * 512;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y + (Math.random() - 0.5) * 80);
    ctx.stroke();
  }
  return toTexture(c, 1);
}

/** Radial gold sprite for particles. */
export function glowSprite(color = '255,205,90'): THREE.CanvasTexture {
  const [c, ctx] = canvas(64);
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, `rgba(${color},1)`);
  g.addColorStop(0.35, `rgba(${color},0.6)`);
  g.addColorStop(1, `rgba(${color},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
