// The landscape behind the page. It is painted small with plain shapes, then cut down to a few colours in a dot pattern (8x8 Bayer dithering).
const canvas = document.getElementById('scene'), DOT = 3;
const PALETTE = ['#9cc5fc', '#c3dcff', '#e4f0ff', '#fdfaf7', '#ffe9b0', '#f8c94a', '#a6e092', '#2f9966', '#0b5d46', '#083b2e', '#101828'].map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));

function paint(g, w, h) {
  const fade = (y0, y1, ...colours) => { const f = g.createLinearGradient(0, y0, 0, y1); colours.forEach((c, i) => f.addColorStop(i / (colours.length - 1), c)); return f; };
  const blob = (x, y, rx, ry = rx, turn = 0) => { g.beginPath(); g.ellipse(x, y, rx, ry, turn, 0, 7); g.fill(); };
  g.fillStyle = fade(0, h * 0.42, '#8fbcfb', '#cfe3ff', '#fff3d6'); g.fillRect(0, 0, w, h);
  g.fillStyle = fade(h * 0.24, h * 0.42, '#ffd45e', '#ffe9b0'); blob(w * 0.62, h * 0.36, h * 0.085);
  for (const [x, y, s] of [[0.52, 0.09, 1], [0.8, 0.06, 1.3], [0.4, 0.31, 0.7], [0.97, 0.12, 0.9], [0.75, 0.33, 0.6]]) {
    g.fillStyle = fade(h * y - 8 * s, h * y + 7 * s, '#ffffff', '#c3dcff');
    for (const [dx, dy, r] of [[-13, 2, 6], [-4, -2, 9], [7, -1, 8], [15, 3, 5]]) blob(w * x + dx * s, h * y + dy * s, r * s * 1.25, r * s * 0.8);
  }
  const hill = (top, size, waves, shift, from, to) => {
    g.beginPath(); g.moveTo(-2, h);
    for (let x = -2; x <= w + 2; x += 2) g.lineTo(x, h * top - size * (Math.sin((x / w) * waves + shift) + 0.4 * Math.sin((x / w) * waves * 2.3 + shift * 2)));
    g.lineTo(w + 2, h); g.fillStyle = fade(h * top - size, h * top + h * 0.3, from, to); g.fill(); g.strokeStyle = '#101828'; g.lineWidth = 1; g.stroke();
  };
  hill(0.4, 9, 9, 0.6, '#c4efb4', '#5bb77c'); hill(0.45, 7, 6, 2.4, '#7fd08a', '#1f7d58'); hill(0.52, 6, 7, 4.4, '#2f9966', '#083b2e');
  const leaf = (x, y, long, turn) => {
    g.save(); g.translate(x, y); g.rotate(turn); g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(long * 0.32, -long * 0.6, 0, -long); g.quadraticCurveTo(-long * 0.32, -long * 0.6, 0, 0);
    g.fillStyle = fade(-long, 0, '#5cc17f', '#0b5d46'); g.fill(); g.stroke(); g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -long * 0.85); g.stroke(); g.restore();
  };
  const flower = (x, y, r) => {
    for (let i = 0; i < 6; i++) { g.fillStyle = i % 2 ? '#fdfaf7' : '#ffe9b0'; g.beginPath(); g.ellipse(x + Math.cos(i * 1.047) * r * 0.62, y + Math.sin(i * 1.047) * r * 0.62, r * 0.62, r * 0.4, i * 1.047, 0, 7); g.fill(); g.stroke(); }
    g.fillStyle = '#f8c94a'; blob(x, y, r * 0.34); g.stroke();
  };
  for (const [x, side] of [[w * 0.02, 1], [w * 0.965, -1]]) {
    for (const [long, turn] of [[h * 0.5, 0.15], [h * 0.42, 0.62], [h * 0.4, -0.35], [h * 0.32, 1.05], [h * 0.3, -0.8]]) leaf(x, h * 0.66, long * 0.68, turn * side);
    flower(x + 26 * side, h * 0.37, h * 0.055); flower(x + 2 * side, h * 0.45, h * 0.05); flower(x + 54 * side, h * 0.41, h * 0.04);
  }
  g.fillStyle = fade(h * 0.7, h, 'rgb(253 250 247 / 0)', '#fdfaf7'); g.fillRect(0, h * 0.7, w, h);
}

const threshold = (x, y) => { let v = 0; for (let bit = 0; bit < 3; bit++) v = v * 4 + (((x ^ y) >> bit) & 1) * 2 + ((y >> bit) & 1); return v - 32; };
function draw() {
  const w = (canvas.width = Math.ceil(canvas.clientWidth / DOT)), h = (canvas.height = Math.ceil(canvas.clientHeight / DOT)), g = canvas.getContext('2d', { willReadFrequently: true });
  paint(g, w, h);
  const image = g.getImageData(0, 0, w, h), p = image.data;
  for (let i = 0; i < p.length; i += 4) {
    const t = threshold((i / 4) % w, Math.floor(i / 4 / w)), far = ([r, g, b]) => (p[i] + t - r) ** 2 + (p[i + 1] + t - g) ** 2 + (p[i + 2] + t - b) ** 2;
    [p[i], p[i + 1], p[i + 2]] = PALETTE.reduce((best, c) => (far(c) < far(best) ? c : best));
  }
  g.putImageData(image, 0, 0);
}
let width = 0;
new ResizeObserver(() => { if (canvas.clientWidth !== width) { width = canvas.clientWidth; draw(); } }).observe(canvas);
