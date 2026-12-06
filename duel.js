const el = id => document.getElementById(id);
const {url,publishableKey} = window.duelConfig;
const invite = new URLSearchParams(location.search).get('room');
let client, room, state, pending=false, map, player, marker, guess, shown='', mapsPromise, authType;
let offset=0, lastSecond, audio;
el('nick').value=localStorage.getItem('pg_duel_nick')||'';
el('enter').textContent=invite?'Войти в комнату':'Создать комнату';
el('sound').checked=localStorage.getItem('pg_sound')==='true';
el('sound').onchange=()=>localStorage.setItem('pg_sound',el('sound').checked);
document.addEventListener('click',()=>{if(el('sound').checked && window.AudioContext){audio??=new AudioContext();audio.resume().catch(()=>{});}});
function signal(hz){
  if(!el('sound').checked || audio?.state!=='running')return;
  const osc=audio.createOscillator(),gain=audio.createGain();
  osc.frequency.value=hz;gain.gain.setValueAtTime(.035,audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(.001,audio.currentTime+.09);
  osc.connect(gain);gain.connect(audio.destination);osc.start();osc.stop(audio.currentTime+.1);
}
function report(err){el('error').textContent=err.message||String(err);}
async function bindClient(){
  if(!url||!publishableKey)throw Error('Для дуэлей ещё не подключён сервер комнат.');
  const {createClient}=await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  client=createClient(url,publishableKey);
}
async function wrapped(fn){
  if(pending)return;
  pending=true;el('error').textContent='';
  try{if(!client)await bindClient();await fn();}catch(e){report(e);}finally{pending=false;}
}
async function check(p){const {data,error}=await p;if(error)throw error;return data;}
el('send').onclick=()=>wrapped(async()=>{
  const email=el('email').value.trim();if(!email||!el('email').reportValidity())return;
  const {session}=await check(client.auth.getSession());
  authType=session?.user.is_anonymous&&el('linkGuest').checked?'email_change':'email';
  if(authType==='email_change')await check(client.auth.updateUser({email}));
  else await check(client.auth.signInWithOtp({email}));
  el('status').textContent='Введите код из письма.';
});
el('verify').onclick=()=>wrapped(async()=>{
  await check(client.auth.verifyOtp({email:el('email').value.trim(),token:el('otp').value.trim(),type:authType||'email'}));
  el('status').textContent='Вход подтверждён.';
});
async function action(action,extra={}){
  const next=await check(client.rpc('duel_action',{action,room:room||null,turn:state?.n||0,...extra}));
  room=next.id;state=next;offset=Date.parse(next.now)-Date.now();await render();
}
el('enter').onclick=()=>wrapped(async()=>{
  const nickname=el('nick').value.trim();if(!nickname){el('nick').focus();throw Error('Введите ник.');}
  localStorage.setItem('pg_duel_nick',nickname);
  if(!(await check(client.auth.getSession())).session)await check(client.auth.signInAnonymously());
  room=invite;await action(invite?'join':'create',{nickname});
  history.replaceState(null,'','?room='+room);
});
el('invite').onclick=async()=>{try{await navigator.clipboard.writeText(location.href);el('status').textContent='Ссылка скопирована.';}catch{el('status').textContent=location.href;}};
el('skip').onclick=()=>wrapped(()=>action('skip'));
el('readyBtn').onclick=()=>wrapped(()=>action('ready'));
el('guessBtn').onclick=()=>wrapped(()=>action('guess',{mark:guess}));
el('exitBtn').onclick=()=>wrapped(async()=>{if(state.phase!=='finished')await action('leave');location.href='./';});
function loadMaps(){
  if(!mapsPromise)mapsPromise=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='https://api-maps.yandex.ru/2.1/?lang=ru_RU&apikey='+encodeURIComponent(API_KEY);
    script.onload=()=>window.ymaps.ready(resolve);script.onerror=()=>{mapsPromise=null;reject(Error('Не удалось загрузить карты.'));};document.head.append(script);
  });
  return mapsPromise;
}
function ensureMap(){
  if(!map){
    map=new ymaps.Map('map',{center:[58.01,56.24],zoom:11,controls:['zoomControl']});
    map.events.add('click',e=>{
      if(state.phase!=='play'||state.sent)return;
      guess=e.get('coords');if(marker)map.geoObjects.remove(marker);
      marker=new ymaps.Placemark(guess);map.geoObjects.add(marker);el('guessBtn').disabled=false;
    });
  }
}
async function prepare(){
  await loadMaps();
  const panos=await ymaps.panorama.locate(state.target,{layer:'yandex#panorama'});
  if(!panos.length)throw Error('Панорама недоступна.');
  player=new ymaps.panorama.Player('view',panos[0],{direction:[0,0],span:[90,60],controls:[]});
  ensureMap();
  map.geoObjects.removeAll();guess=marker=null;map.setCenter([58.01,56.24],11);lastSecond=undefined;
}
async function render(){
  const s=state, key=s.n+'/'+s.phase, changed=key!==shown;
  el('entry').hidden=true;el('room').hidden=false;
  el('health').textContent=s.names.map((name,i)=>name+' · '+s.hp[i]+' HP').join('   /   ');
  el('invite').hidden=s.phase!=='waiting';
  el('view').hidden=!['loading','play'].includes(s.phase);
  el('map').hidden=!['loading','play','result','finished'].includes(s.phase)||!s.target;
  el('readyBtn').hidden=!['between','result'].includes(s.phase)||s.ready;
  el('guessBtn').hidden=s.phase!=='play'||s.sent;el('guessBtn').disabled=!guess;
  const status={waiting:'Пригласи друга по ссылке.',between:s.ready?'Ждём готовности соперника.':'Оба игрока в комнате.',loading:'Открываем панораму…',play:s.sent?'Ответ принят. Ждём соперника.':'Раунд '+s.n+' · поставь метку',result:'Раунд '+s.n+' завершён',finished:s.hp[s.seat-1]===0?'Поражение':'Победа'};
  el('status').textContent=status[s.phase];el('summary').textContent='';
  if(changed && ['loading','play'].includes(s.phase) && (!player||shown.split('/')[0]!==String(s.n))){
    player?.destroy();player=null;try{await prepare();}catch(e){el('skip').hidden=s.phase!=='loading';throw e;}
  }
  el('skip').hidden=true;
  shown=key;
  if(s.phase==='loading'&&!s.ready){await action('ready');return;}
  if(['result','finished'].includes(s.phase)){
    if(lastSecond!==undefined&&lastSecond!==0){signal(340);lastSecond=0;}
    player?.destroy();player=null;
    if(s.scores)el('summary').textContent=s.names.map((n,i)=>n+' · '+s.scores[i]+' оч.').join(' / ');
    if(changed && s.target){
      await loadMaps();ensureMap();
      map.geoObjects.removeAll();map.geoObjects.add(new ymaps.Placemark(s.target,{iconCaption:'Место старта'}));
      for(const [seat,coords] of Object.entries(s.guesses||{}))map.geoObjects.add(new ymaps.Placemark(coords,{iconCaption:Number(seat)===s.seat?'Твоя метка':'Соперник'},{preset:'islands#redDotIcon'}));
      const bounds=map.geoObjects.getBounds();if(bounds)map.setBounds(bounds,{checkZoomRange:true,zoomMargin:35});
    }
  }
}
setInterval(()=>{if(room&&state&&state.phase!=='finished')wrapped(()=>action('poll'));},1000);
setInterval(()=>{
  if(!state?.ends||state.phase!=='play'){el('time').textContent='';return;}
  const left=Math.max(0,Math.ceil((Date.parse(state.ends)-Date.now()-offset)/1000));
  el('time').textContent=left+' с';if(lastSecond!==left){signal(left?710:340);lastSecond=left;}
},100);
if(!url)el('status').textContent='Сервер дуэлей ещё не подключён.';
