// Coordinates in the game and collector are always [latitude, longitude].
const PermGameZone = (() => {
  const radians = Math.PI / 180;
  const distance = (a, b) => {
    const h = Math.sin((a[0] - b[0]) * radians / 2) ** 2 +
      Math.cos(a[0] * radians) * Math.cos(b[0] * radians) *
      Math.sin((a[1] - b[1]) * radians / 2) ** 2;
    return 12742017.6 * Math.asin(Math.min(1, Math.sqrt(h)));
  };
  const valid = p => Array.isArray(p) && p.length === 2 &&
    Number.isFinite(p[0]) && Number.isFinite(p[1]) &&
    Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180;
  function bounds(points){
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [lat, lon] of points){
      box[0] = Math.min(box[0], lat);
      box[1] = Math.min(box[1], lon);
      box[2] = Math.max(box[2], lat);
      box[3] = Math.max(box[3], lon);
    }
    return box;
  }
  const inBox = ([lat, lon], [s, w, n, e], padding = 0) =>
    lat >= s - padding && lat <= n + padding && lon >= w - padding && lon <= e + padding;
  function inRing([lat, lon], ring){
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++){
      const [a, x] = ring[i], [b, y] = ring[j];
      if ((a > lat) !== (b > lat) && lon < x + (y - x) * (lat - a) / (b - a)) inside = !inside;
    }
    return inside;
  }
  const outlineBox = bounds(PERM_ZONE_DATA.outline);
  const water = PERM_ZONE_DATA.water.map(([outer, holes]) => ({outer, holes, box:bounds(outer)}));
  const bridges = PERM_ZONE_DATA.bridges.map(line => ({line, box:bounds(line)}));
  function nearLine([lat, lon], line, radius){
    const lonScale = 111195 * Math.cos(lat * radians);
    for (let i = 1; i < line.length; i++){
      const [a, b] = [line[i - 1], line[i]];
      const ax = (a[1] - lon) * lonScale, ay = (a[0] - lat) * 111195;
      const dx = (b[1] - a[1]) * lonScale, dy = (b[0] - a[0]) * 111195;
      const squaredLength = dx * dx + dy * dy;
      const t = squaredLength ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / squaredLength)) : 0;
      if ((ax + dx * t) ** 2 + (ay + dy * t) ** 2 <= radius ** 2) return true;
    }
    return false;
  }
  const onBridge = p => bridges.some(b => inBox(p, b.box, .00035) && nearLine(p, b.line, 18));
  const onWater = p => water.some(({outer, holes, box}) =>
    inBox(p, box) && inRing(p, outer) && !holes.some(ring => inRing(p, ring)));
  const contains = p => valid(p) && inBox(p, outlineBox) && inRing(p, PERM_ZONE_DATA.outline) &&
    !PERM_ZONE_DATA.exclusions.some(ring => inRing(p, ring)) &&
    (!onWater(p) || onBridge(p));
  const isCity = p => PERM_ZONE_DATA.builtUp.some(ring => inRing(p, ring));
  return {version:PERM_ZONE_DATA.version, distance, valid, contains, isCity};
})();
if (typeof module !== 'undefined') module.exports = PermGameZone;
