const zone = PermGameZone;
const MIN_DISTANCE = 250, MAX_SNAP = 45;
const storeKey = 'perm-collector-run';
const $ = id => document.getElementById(id);
let base = [], source, state, initialized = false, running = false, stopping = false;

const pointKey = point => point.join(',');
const near = (point, points) => points.some(other =>
  Math.abs(point[0] - other[0]) < .0024 &&
  Math.abs(point[1] - other[1]) < .0045 &&
  zone.distance(point, other) < MIN_DISTANCE);

function log(message){
  $('log').append(message + '\n');
  $('log').scrollTop = $('log').scrollHeight;
}

function restore(){
  const saved = JSON.parse(localStorage.getItem(storeKey) || 'null');
  if (saved && (!Array.isArray(saved.points) || !saved.points.every(zone.valid) ||
    !Array.isArray(saved.done) || !Number.isSafeInteger(saved.calls) || saved.calls < 0)){
    throw new Error('Сохранённые результаты повреждены.');
  }
  return {
    version:source.version,
    done:new Set(saved?.version === source.version ? saved.done : []),
    points:saved?.points || [],
    calls:saved?.calls || 0
  };
}

function save(){
  localStorage.setItem(storeKey, JSON.stringify({...state, done:[...state.done]}));
}

function stagedPoints(){
  const staged = [];
  for (const point of state.points){
    if (zone.contains(point) && !near(point, base) && !near(point, staged)) staged.push(point);
  }
  return staged;
}

function render(calls = 0){
  $('go').disabled = !initialized || running;
  $('budget').disabled = running;
  $('stop').disabled = !running || stopping;
  if (!state) return;
  const pending = stagedPoints().length;
  $('dl').disabled = $('dlNew').disabled = running || pending === 0;
  $('stat').textContent = `В базе: ${base.length} · новых к добавлению: ${pending} · вызовов за запуск: ${calls} · в этом браузере: ${state.calls}`;
}

async function json(path){
  const response = await fetch(path, {cache:'no-cache'});
  if (!response.ok) throw new Error(`Не удалось прочитать ${path} (HTTP ${response.status}).`);
  return response.json();
}

async function loadBase(){
  const points = await json('points.json');
  if (!Array.isArray(points) || !points.every(zone.valid)) throw new Error('В points.json ожидались координаты [широта, долгота].');
  base = points;
}

async function prepare(){
  if (location.protocol === 'file:') throw new Error('Открой collector.html через локальный HTTP-сервер.');
  [source] = await Promise.all([json('collector-candidates.json'), loadBase()]);
  if (!source || !Array.isArray(source.city) || !Array.isArray(source.outskirts)) throw new Error('Не удалось прочитать дорожную выборку.');
  state = restore();
  initialized = true;
  render();
  log(`Дорожных кандидатов: ${source.city.length + source.outskirts.length}. Яндекс подключится при запуске сбора.`);
}

function ranked(points, reference){
  const cells = new Map();
  for (const point of points){
    if (!zone.contains(point) || state.done.has(pointKey(point)) || near(point, reference)) continue;
    const bucket = Math.floor(point[0] / .016) + ':' + Math.floor(point[1] / .026);
    if (!cells.has(bucket)) cells.set(bucket, []);
    cells.get(bucket).push(point);
  }
  // One candidate per part of the map on each pass through the cells.
  const groups = [...cells.values()];
  const output = [];
  for (let i = 0; groups.length; i++){
    for (let j = groups.length - 1; j >= 0; j--){
      output.push(groups[j][i]);
      if (i + 1 >= groups[j].length) groups.splice(j, 1);
    }
  }
  return output;
}

function queue(reference){
  const city = ranked(source.city, reference), outskirts = ranked(source.outskirts, reference);
  const ordered = [];
  for (let i = 0, j = 0; i < city.length || j < outskirts.length;){
    ordered.push(...city.slice(i, i + 4));
    i += 4;
    if (j < outskirts.length) ordered.push(outskirts[j++]);
  }
  return ordered;
}

function loadMaps(){
  return new Promise((resolve, reject) => {
    if (window.ymaps?.panorama?.locate){ resolve(); return; }
    const script = document.createElement('script');
    let finished = false;
    function settle(error){
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (error){ script.remove(); reject(new Error(error)); }
      else resolve();
    }
    const timeout = setTimeout(() => settle('Яндекс API не загрузился за 20 секунд.'), 20000);
    script.src = 'https://api-maps.yandex.ru/2.1/?' + new URLSearchParams({apikey:API_KEY, lang:'ru_RU'});
    script.onerror = () => settle('Не удалось загрузить Яндекс API.');
    script.onload = () => window.ymaps?.ready
      ? ymaps.ready(() => settle())
      : settle('Яндекс API не инициализировался.');
    document.head.append(script);
  });
}

async function locate(point){
  let timeout;
  try {
    return await Promise.race([
      Promise.resolve(ymaps.panorama.locate(point, {layer:'yandex#panorama'})),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Яндекс не ответил на поиск за 15 секунд.')), 15000); })
    ]);
  } finally { clearTimeout(timeout); }
}

async function collect(limit){
  state = restore();
  await loadBase();
  const reference = base.concat(stagedPoints());
  const candidates = queue(reference);
  if (!candidates.length){ log('Новых дорожных кандидатов для проверки не осталось.'); return; }
  log(`Готово к проверке: ${candidates.length}. Лимит запуска: ${limit} вызовов.`);
  if (stopping) return;
  await loadMaps();
  let calls = 0, added = 0, rejected = 0;
  try {
    for (const point of candidates){
      if (stopping || calls >= limit) break;
      if (near(point, reference)) continue;
      state.calls++;
      save(); // Charge the attempt before sending it, including a failed or interrupted request.
      calls++;
      render(calls);
      const panoramas = await locate(point);
      const acceptable = panoramas.map(p => p.getPosition().slice(0, 2).map(v => +v.toFixed(5)))
        .find(pos => zone.contains(pos) && zone.distance(pos, point) <= MAX_SNAP && !near(pos, reference));
      if (acceptable){
        reference.push(acceptable);
        state.points.push(acceptable);
        added++;
      } else rejected++;
      state.done.add(pointKey(point));
      save();
    }
  } finally {
    log(`За этот запуск: ${calls} вызовов, ${added} новых точек, ${rejected} без подходящей панорамы.`);
    render(calls);
  }
}

function safeMessage(error){
  return String(error?.message || error).replace(/https?:\/\/\S+/gi, '[адрес скрыт]')
    .replace(API_KEY, '[ключ скрыт]').slice(0, 220);
}

async function start(){
  if (running) return;
  const limit = $('budget').valueAsNumber;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100){
    $('budget').reportValidity();
    return;
  }
  running = true;
  stopping = false;
  render();
  try {
    if (navigator.locks){
      await navigator.locks.request(storeKey, {ifAvailable:true}, lock =>
        lock ? collect(limit) : log('Сбор уже идёт в другой вкладке.'));
    } else await collect(limit);
  } catch (error){
    log(`Сбор остановлен: ${safeMessage(error)} Последний незавершённый поиск останется в очереди.`);
  } finally {
    running = false;
    $('go').textContent = 'Продолжить сбор';
    $('go').disabled = $('budget').disabled = false;
    $('stop').disabled = true;
    $('dl').disabled = $('dlNew').disabled = stagedPoints().length === 0;
  }
}

function download(points, filename){
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(points) + '\n'], {type:'application/json'}));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

$('go').onclick = start;
$('stop').onclick = () => {
  stopping = true;
  $('stop').disabled = true;
  log('Останавливаю сбор после текущего запроса.');
};
$('dl').onclick = () => download(base.concat(stagedPoints()), 'points.json');
$('dlNew').onclick = () => download(stagedPoints(), 'points-new.json');
prepare().catch(error => log(safeMessage(error)));
