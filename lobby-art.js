// A static star field and two routes frame the Perm miniatures.
const hero = document.querySelector('.hero-field');
const sky = document.getElementById('sky');
const ctx = sky.getContext('2d');
function paintSky() {
  const {width, height} = hero.getBoundingClientRect();
  if (!width || !height || !ctx) return;
  const density = Math.min(window.devicePixelRatio || 1, 2);
  sky.width = Math.round(width * density);
  sky.height = Math.round(height * density);
  ctx.setTransform(density, 0, 0, density, 0, 0);
  let seed = 59;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  for (let i = 0; i < width * height / 390; i++) {
    const x = random() * width, y = random() * height;
    const radius = .3 + random() ** 3 * 1.15;
    ctx.fillStyle = 'rgba(207,239,255,' + (.09 + random() * .32) + ')';
    ctx.fillRect(x, y, radius, radius);
  }
  ctx.save();
  ctx.scale(width / 1200, height / 550);
  ctx.lineWidth = 1.3;
  ctx.strokeStyle = 'rgba(188,227,255,.43)';
  ctx.setLineDash([3, 7]);
  ctx.beginPath();
  ctx.moveTo(-20, 365);
  ctx.bezierCurveTo(45, 205, 325, 360, 260, 182);
  ctx.bezierCurveTo(218, 64, 122, 132, 196, 177);
  ctx.bezierCurveTo(247, 201, 321, 112, 325, -20);
  ctx.moveTo(930, 565);
  ctx.bezierCurveTo(865, 425, 1235, 328, 1095, 229);
  ctx.bezierCurveTo(977, 152, 946, 317, 1031, 285);
  ctx.bezierCurveTo(1104, 259, 1040, 134, 1220, 121);
  ctx.stroke();
  ctx.restore();
}
new ResizeObserver(paintSky).observe(hero);
const pointerMotion = matchMedia('(hover:hover) and (pointer:fine) and (prefers-reduced-motion:no-preference)');
hero.addEventListener('pointermove', event => {
  if (!pointerMotion.matches) return;
  const rect = hero.getBoundingClientRect();
  hero.style.setProperty('--drift-x', (event.clientX - rect.left - rect.width / 2) / rect.width * 15 + 'px');
  hero.style.setProperty('--drift-y', (event.clientY - rect.top - rect.height / 2) / rect.height * 12 + 'px');
});
hero.addEventListener('pointerleave', () => {
  hero.style.removeProperty('--drift-x');
  hero.style.removeProperty('--drift-y');
});

