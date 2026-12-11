/* ===== Дуэль · Угадай Пермь ===== */
const $ = id => document.getElementById(id);
const { url, publishableKey } = window.duelConfig;
const invite = new URLSearchParams(location.search).get('room');
const MAX_HP = 6000;
const CENTER = [58.0105, 56.2330];

let client, room, state, pending = false, map, resMap, player, marker, guess;
let shown = '', mapsPromise, authType, offset = 0, lastSecond, audio;
let startPano, startPos, loadedRound = -1, uiNames = '';

const escapeHTML = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtDist = d => d == null ? 'Нет ответа' : d < 1000 ? Math.round(d) + ' м' : (d / 1000).toFixed(2).replace('.', ',') + ' км';

/* ===== Настройки игрока ===== */
$('nick').value = localStorage.getItem('pg_duel_nick') || '';
$('enter').textContent = invite ? 'Войти в комнату' : 'Создать комнату';
$('sound').checked = localStorage.getItem('pg_sound') === 'true';
$('sound').onchange = () => localStorage.setItem('pg_sound', $('sound').checked);

/* ===== Звук ===== */
document.addEventListener('click', () => {
  if ($('sound').checked && window.AudioContext) {
    audio ??= new AudioContext();
    audio.resume().catch(() => {});
  }
});
function signal(hz, dur = 0.09) {
  if (!$('sound').checked || audio?.state !== 'running') return;
  const osc = audio.createOscillator(), gain = audio.createGain();
  osc.frequency.value = hz;
  gain.gain.setValueAtTime(0.035, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + dur * 0.9);
  osc.connect(gain); gain.connect(audio.destination);
  osc.start(); osc.stop(audio.currentTime + dur);
}

/* ===== Supabase ===== */
function report(err) { $('error').textContent = err?.message || String(err); }
async function bindClient() {
  if (!url || !publishableKey) throw Error('Для дуэлей ещё не подключён сервер комнат.');
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  client = createClient(url, publishableKey);
}
async function wrapped(fn) {
  if (pending) return;
  pending = true; $('error').textContent = '';
  try { if (!client) await bindClient(); await fn(); }
  catch (e) { report(e); }
  finally { pending = false; }
}
async function check(p) { const { data, error } = await p; if (error) throw error; return data; }

$('send').onclick = () => wrapped(async () => {
  const email = $('email').value.trim();
  if (!email || !$('email').reportValidity()) return;
  const { session } = await check(client.auth.getSession());
  authType = session?.user.is_anonymous && $('linkGuest').checked ? 'email_change' : 'email';
  if (authType === 'email_change') await check(client.auth.updateUser({ email }));
  else await check(client.auth.signInWithOtp({ email }));
  $('status').textContent = 'Введите код из письма.';
});
$('verify').onclick = () => wrapped(async () => {
  await check(client.auth.verifyOtp({ email: $('email').value.trim(), token: $('otp').value.trim(), type: authType || 'email' }));
  $('status').textContent = 'Вход подтверждён.';
});

async function action(action, extra = {}) {
  const started = Date.now();
  const next = await check(client.rpc('duel_action', { action, room: room || null, turn: state?.turn_token ?? state?.n ?? 0, ...extra }));
  room = next.id; state = next; offset = Date.parse(next.now) - (started + Date.now()) / 2;
  await render();
}

function deadlinePassed(s = state) {
  return !!(s && s.ends && Date.parse(s.ends) - offset <= Date.now());
}

/* ===== Вход и комната ===== */
$('enter').onclick = () => wrapped(async () => {
  const nickname = $('nick').value.trim();
  if (!nickname) { $('nick').focus(); throw Error('Введите ник.'); }
  localStorage.setItem('pg_duel_nick', nickname);
  if (!(await check(client.auth.getSession())).session) await check(client.auth.signInAnonymously());
  room = invite;
  await action(invite ? 'join' : 'create', { nickname });
  history.replaceState(null, '', '?room=' + room);
});
$('invite').onclick = async () => {
  try { await navigator.clipboard.writeText(location.href); $('invite').textContent = 'Скопировано ✓'; }
  catch { $('invite').textContent = 'Скопируй адрес вручную'; }
};
async function leaveRoom() {
  if (state && state.phase !== 'finished') await wrapped(() => action('leave'));
  location.href = './';
}
$('leave').onclick = leaveRoom;
$('exitWaiting').onclick = leaveRoom;

/* Делегирование кнопок в оверлее */
$('game').addEventListener('click', e => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const a = btn.dataset.action;
  if (a === 'ready') wrapped(() => action('ready'));
  else if (a === 'skip') wrapped(() => action('skip'));
  else if (a === 'invite') { navigator.clipboard.writeText(location.href).then(() => btn.textContent = 'Скопировано', () => btn.textContent = location.href); }
  else if (a === 'rematch') wrapped(() => action('rematch'));
  else if (a === 'menu') { sessionStorage.setItem('duel-lobby', room); render(); }
});

/* ===== Яндекс Карты ===== */
function loadMaps() {
  if (!mapsPromise) mapsPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://api-maps.yandex.ru/2.1/?lang=ru_RU&apikey=' + encodeURIComponent(API_KEY);
    script.onload = () => window.ymaps.ready(resolve);
    script.onerror = () => { mapsPromise = null; reject(Error('Не удалось загрузить карты.')); };
    document.head.append(script);
  });
  return mapsPromise;
}

function ensureMap() {
  if (!map) {
    map = new ymaps.Map('minimap', { center: CENTER, zoom: 11, controls: [] }, { suppressMapOpenBlock: true, yandexMapDisablePoiInteractivity: true });
    map.events.add('click', e => {
      if (state?.phase !== 'play' || state.sent) return;
      guess = e.get('coords');
      if (marker) map.geoObjects.remove(marker);
      marker = new ymaps.Placemark(guess, {}, { preset: 'islands#redCircleDotIcon' });
      map.geoObjects.add(marker);
      $('guessBtn').disabled = false;
      signal(510, 0.06);
    });
    new ResizeObserver(([entry]) => {
      if (!entry.contentRect.width || !entry.contentRect.height) return;
      const center = map.getCenter(), zoom = map.getZoom();
      map.container.fitToViewport();
      const nextCenter = map.getCenter();
      if (map.getZoom() !== zoom || Math.abs(nextCenter[0] - center[0]) > 1e-8 || Math.abs(nextCenter[1] - center[1]) > 1e-8) {
        map.setCenter(center, zoom);
      }
    }).observe($('minimap'));
  }
}

function ensureResultMap() {
  if (!resMap) {
    resMap = new ymaps.Map('resultMap', { center: CENTER, zoom: 12, controls: [] }, { suppressMapOpenBlock: true, yandexMapDisablePoiInteractivity: true });
    new ResizeObserver(() => resMap.container.fitToViewport()).observe($('resultMap'));
  }
  resMap.container.fitToViewport();
}

/* ===== Панорама ===== */
function destroyPlayer() { if (player) { player.destroy(); player = null; } }

async function prepare() {
  await loadMaps();
  const panos = await ymaps.panorama.locate(state.target, { layer: 'yandex#panorama' });
  if (!panos.length) throw Error('Панорама недоступна.');
  startPano = panos[0];
  startPos = startPano.getPosition().slice(0, 2).join(',');
  player = new ymaps.panorama.Player('pano', startPano, {
    direction: [Math.random() * 360, 0], span: [90, 60],
    controls: [], hotkeysEnabled: true, autoFitToViewport: 'always', suppressMapOpenBlock: true
  });
  player.events.add('directionchange', drawCompass);
  player.events.add('panoramachange', updateHomeButton);
  drawCompass();
  ensureMap();
  map.geoObjects.removeAll();
  guess = null; marker = null; $('guessBtn').disabled = true;
  map.setCenter(CENTER, 11);
  updateHomeButton();
}

function updateHomeButton() {
  if (!player || !startPano) { $('homeBtn').hidden = true; return; }
  const cur = player.getPanorama();
  const curPos = cur?.getPosition ? cur.getPosition().slice(0, 2).join(',') : '';
  $('homeBtn').hidden = curPos === startPos;
}
$('homeBtn').onclick = () => { if (player && startPano) player.setPanorama(startPano); };

function drawCompass() {
  const yaw = player ? player.getDirection()[0] : 0;
  $('compassDial').setAttribute('transform', 'rotate(' + (-yaw) + ' 50 50)');
}

$('guessBtn').onclick = () => {
  if (guess && state?.phase === 'play' && !state.sent && !deadlinePassed(state)) {
    wrapped(() => action('guess', { mark: guess }));
  }
};

/* Мини-карта: раскрытие */
const mapPanel = $('guessPanel');
const hoverMap = matchMedia('(hover: hover) and (pointer: fine)');
let mapSize = 0;
function setMapSize(size) {
  mapSize = size;
  mapPanel.dataset.size = size;
  $('miniTg').setAttribute('aria-expanded', size !== 0);
  $('miniTg').textContent = size === 2 ? (hoverMap.matches ? 'Свернуть' : 'Уменьшить') : 'Развернуть';
}
$('miniTg').onclick = () => setMapSize(hoverMap.matches ? (mapSize === 2 ? 0 : 2) : (mapSize + 1) % 3);
hoverMap.addEventListener('change', () => setMapSize(0));
setMapSize(0);

/* ===== Отрисовка ===== */
function showScreen(name) {
  $('entry').hidden = name !== 'entry';
  $('waiting').hidden = name !== 'waiting';
  $('game').hidden = name !== 'game';
}

function hpRowHTML(name, isYou) {
  return `<div class="hp-avatar">${escapeHTML((name || '?').charAt(0).toUpperCase())}</div>
    <div class="hp-body"><div class="hp-name">${escapeHTML(name)}${isYou ? ' · ты' : ''}</div>
      <div class="hp-track"><div class="hp-fill"></div></div></div>
    <div class="hp-num"></div>`;
}
function setHp(row, hp) {
  const pct = Math.max(0, Math.min(100, hp / MAX_HP * 100));
  row.classList.toggle('low', hp <= MAX_HP * 0.25);
  const fill = row.querySelector('.hp-fill');
  const num = row.querySelector('.hp-num');
  if (fill) fill.style.width = pct + '%';
  if (num) num.textContent = hp;
}
function renderTopBar(s) {
  $('roundNum').textContent = s.n || '1';
  const seat = s.seat, other = 3 - seat;
  const youName = (s.names && s.names[seat - 1]) || 'Ты';
  const oppName = (s.names && s.names[other - 1]) || 'Соперник';
  const nameKey = seat + '|' + youName + '|' + oppName;
  if (nameKey !== uiNames) {
    uiNames = nameKey;
    $('hpYou').innerHTML = hpRowHTML(youName, true);
    $('hpOpp').innerHTML = hpRowHTML(oppName, false);
  }
  setHp($('hpYou'), s.hp[seat - 1]);
  setHp($('hpOpp'), s.hp[other - 1]);
}

function updatePlayStatus(s) {
  if (s.phase !== 'play') { $('playStatus').hidden = true; return; }
  if (s.sent) { $('playStatus').hidden = false; $('playStatus').innerHTML = 'Ответ принят · ждём соперника.'; return; }
  if (deadlinePassed(s)) { $('playStatus').hidden = false; $('playStatus').innerHTML = 'Время вышло'; return; }
  if (!s.ends) { $('playStatus').hidden = true; }
}

function betweenHTML(s) {
  if (s.ready) return `<div class="spinner"></div><h2>Ждём соперника</h2><p>Оба игрока в комнате. Соперник ещё не готов.</p>`;
  return `<h2>Раунд ${s.n + 1}</h2><p>Оба игрока в комнате. Нажми «Готов», чтобы начать.</p>
    <button class="btn btn-primary" data-action="ready">Готов</button>`;
}
function loadingHTML(s) {
  return `<div class="spinner"></div><h2>${s.ready ? 'Ждём соперника' : 'Загружаем панораму'}</h2>
    <p>${s.ready ? 'Соперник ещё открывает панораму.' : 'Раунд ' + s.n + ' · подбираем место в Перми.'}</p>`;
}
function loadingErrorHTML(e) {
  return `<h2>Панорама недоступна</h2><p>${escapeHTML(e?.message || 'Не удалось открыть панораму.')}</p>
    <button class="btn btn-primary" data-action="skip">Заменить панораму</button>`;
}
async function renderFinished(s) {
  await loadMaps();
  ensureResultMap();
  const seat = s.seat, other = 3 - seat;
  const won = s.hp[seat - 1] > 0;
  const youName = (s.names && s.names[seat - 1]) || 'Ты';
  const oppName = (s.names && s.names[other - 1]) || 'Соперник';
  const winnerName = won ? youName : oppName;
  const rt = $('resultTitle');
  rt.textContent = (won ? 'Победа! ' : 'Поражение. ') + 'Победитель — ' + winnerName + '. Проиграл — ' + (won ? oppName : youName);
  rt.className = won ? 'win' : 'lose';

  const myScore = (s.scores && s.scores[seat - 1]) || 0;
  const oppScore = (s.scores && s.scores[other - 1]) || 0;
  const damage = Math.abs(myScore - oppScore);
  const youD = guessDist(s, seat), oppD = guessDist(s, other);
  $('resultPlayers').innerHTML =
    rpHTML(oppName, oppScore, oppD, false, oppScore < myScore ? damage : 0) +
    rpHTML(youName, myScore, youD, true, myScore < oppScore ? damage : 0);

  const wantHint = (!s.ready && (s.want || 0) > 0) ? '<p class="rematch-hint">Соперник хочет реванш.</p>' : '';
  const rematchBtn = s.ready
    ? '<div class="rematch-wait">Ждём соперника</div>'
    : '<button class="btn btn-primary" data-action="rematch">Реванш</button>';
  $('resultActions').innerHTML = `
    <div class="result-meta">HP: ${escapeHTML(youName)} ${s.hp[seat - 1]} — ${escapeHTML(oppName)} ${s.hp[other - 1]}</div>
    ${wantHint}
    <div class="result-buttons">${rematchBtn}<button class="btn" data-action="menu">В лобби</button></div>`;
  drawResultMap(s);
}

function guessDist(s, seat) {
  const g = s.guesses && s.guesses[String(seat)];
  if (!g || !s.target) return null;
  try { return ymaps.coordSystem.geo.getDistance(g, s.target); } catch { return null; }
}
function rpHTML(name, score, dist, isYou, damage) {
  return `<div class="rp${isYou ? ' you' : ''}${damage > 0 ? ' damage' : ''}">
    <div class="rp-head"><span class="hp-avatar">${escapeHTML((name || '?').charAt(0).toUpperCase())}</span>${escapeHTML(name)}${isYou ? ' · ты' : ''}</div>
    <div class="rp-dist">${fmtDist(dist)}</div>
    <div class="rp-score">${score.toLocaleString('ru-RU')} оч.${damage > 0 ? ' · <b>−' + damage + ' HP</b>' : ''}</div>
  </div>`;
}

async function renderResult(s) {
  await loadMaps();
  ensureResultMap();
  const seat = s.seat, other = 3 - seat;
  const myScore = (s.scores && s.scores[seat - 1]) || 0;
  const oppScore = (s.scores && s.scores[other - 1]) || 0;
  const damage = Math.abs(myScore - oppScore);
  let title = 'Ничья', cls = '';
  if (myScore > oppScore) { title = 'Раунд за тобой'; cls = 'win'; }
  else if (myScore < oppScore) { title = 'Раунд за соперником'; cls = 'lose'; }
  const rt = $('resultTitle');
  rt.textContent = 'Раунд ' + s.n + ' · ' + title;
  rt.className = cls;
  const youName = (s.names && s.names[seat - 1]) || 'Ты';
  const oppName = (s.names && s.names[other - 1]) || 'Соперник';
  const youD = guessDist(s, seat), oppD = guessDist(s, other);
  $('resultPlayers').innerHTML =
    rpHTML(oppName, oppScore, oppD, false, oppScore < myScore ? damage : 0) +
    rpHTML(youName, myScore, youD, true, myScore < oppScore ? damage : 0);
  $('resultActions').innerHTML = s.ready
    ? '<div class="rematch-wait">Ждём соперника</div>'
    : '<button class="btn btn-primary" data-action="ready">Дальше</button>';
    drawResultMap(s);
}

function drawResultMap(s) {
  resMap.geoObjects.removeAll();
  const positions = [];
  if (s.target) {
    positions.push(s.target);
    resMap.geoObjects.add(new ymaps.Placemark(s.target, { hintContent: 'Место раунда' }, { preset: 'islands#darkBlueCircleDotIcon' }));
  }
  for (const [seatStr, g] of Object.entries(s.guesses || {})) {
    const seatN = Number(seatStr);
    const mine = seatN === s.seat;
    positions.push(g);
    resMap.geoObjects.add(new ymaps.Placemark(g, { hintContent: mine ? 'Твоя метка' : 'Метка соперника' }, { preset: mine ? 'islands#redCircleDotIcon' : 'islands#yellowCircleIcon' }));
    if (s.target) resMap.geoObjects.add(new ymaps.Polyline([g, s.target], {}, { strokeColor: mine ? '#ea4335' : '#f9ab00', strokeWidth: 3, strokeStyle: 'dash', opacity: 0.9 }));
  }
  if (positions.length > 1) {
    const margin = Math.min(60, Math.floor(Math.min($('resultMap').clientWidth, $('resultMap').clientHeight) / 5));
    try { resMap.setBounds(ymaps.util.bounds.fromPoints(positions), { checkZoomRange: true, zoomMargin: margin, duration: 0 }); }
    catch { resMap.setCenter(positions[0], 12); }
  } else if (positions.length === 1) {
    resMap.setCenter(positions[0], 14);
  }
}

async function render() {
  const s = state;
  const inLobby = s.phase === 'finished' && sessionStorage.getItem('duel-lobby') === room;
  if (s.phase !== 'finished') sessionStorage.removeItem('duel-lobby');
  const key = [s.n, s.phase, s.ready, s.want, inLobby].join('/');
  const changed = key !== shown;

  if (inLobby) {
    destroyPlayer(); loadedRound = null;
    showScreen('game');
    for (const id of ['resultOverlay','guessPanel','compass','playStatus']) $(id).hidden = true;
    $('overlay').hidden = false;
    if (changed) $('overlayContent').innerHTML = '<h2>Лобби дуэли</h2><p>' + s.names.map(escapeHTML).join(' · ') + '</p><button class="btn" data-action="invite">Скопировать ссылку</button>' +
      (s.ready ? '<p>Ждём соперника</p>' : '<button class="btn btn-primary" data-action="rematch">Следующий матч</button>');
    shown = key; return;
  }
  if (s.phase === 'waiting') { showScreen('waiting'); shown = key; return; }
  if (!['between', 'loading', 'play', 'result', 'finished'].includes(s.phase)) { showScreen('entry'); shown = key; return; }
  showScreen('game');

  renderTopBar(s);
  $('compass').hidden = s.phase !== 'play';

  // Панель карты-ответа видна только во время игры
  $('guessPanel').hidden = s.phase !== 'play' || !s.target;
  $('guessBtn').disabled = s.phase !== 'play' || s.sent || !guess || deadlinePassed(s);
  updatePlayStatus(s);

  // Новая панорама для нового раунда
  if (['loading', 'play'].includes(s.phase) && s.target && loadedRound !== s.n) {
    destroyPlayer();
    try {
      await prepare();
      loadedRound = s.n;
      if (state.phase === 'loading' && !state.ready) { await action('ready'); return; }
    } catch (e) {
      if (state.phase === 'loading') { $('overlay').hidden = false; $('overlayContent').innerHTML = loadingErrorHTML(e); }
      return;
    }
  }

  // Разбор фаз
  $('resultOverlay').hidden = s.phase !== 'result' && s.phase !== 'finished';
  if (s.phase === 'result') {
    $('overlay').hidden = true;
    if (changed) { destroyPlayer(); await renderResult(s); }
  } else if (s.phase === 'finished') {
    $('overlay').hidden = true;
    if (changed) { destroyPlayer(); await renderFinished(s); }
  } else if (s.phase === 'between') {
    if (s.n === 0) { loadedRound = null; guess = null; lastSecond = null; }
    $('overlay').hidden = false;
    if (changed) $('overlayContent').innerHTML = betweenHTML(s);
  } else if (s.phase === 'loading') {
    $('overlay').hidden = false;
    if (changed) $('overlayContent').innerHTML = loadingHTML(s);
  } else { // play
    $('overlay').hidden = true;
  }

  shown = key;
}

/* ===== Синхронизация ===== */
setInterval(() => { if (room && state) wrapped(() => action('poll')); }, 1000);
setInterval(() => {
  if (!state || state.phase !== 'play' || !state.ends) return;
  const leftMs = Date.parse(state.ends) - Date.now() - offset;
  const left = Math.max(0, Math.ceil(leftMs / 1000));
  if (leftMs <= 0) {
    $('playStatus').hidden = false;
    $('playStatus').innerHTML = 'Время вышло';
    $('guessBtn').disabled = true;
    return;
  }
  $('playStatus').hidden = false;
  $('playStatus').innerHTML = (state.sent ? 'Ответ принят. Осталось: <b>' : 'Соперник ответил. Осталось: <b>') + left + ' с</b>';
  if (lastSecond !== left) { signal(left ? 710 : 340, 0.06); lastSecond = left; }
}, 100);

if (!url || !publishableKey) {
  $('error').textContent = 'Сервер дуэлей ещё не подключён.';
  $('enter').disabled = true;
}
