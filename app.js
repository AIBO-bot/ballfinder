'use strict';
{
// ---------- helpers ----------
const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const toRad = d => d * Math.PI / 180, toDeg = r => r * 180 / Math.PI;
const norm360 = a => ((a % 360) + 360) % 360;
const norm180 = a => { a = norm360(a); return a > 180 ? a - 360 : a; };
const M = 111320; // metres per degree of latitude
const COMPASS_ERR = 3; // degrees, typical phone compass error after calibration

// position p moved d metres along compass bearing brg
function offset(p, brg, d) {
  const n = d * Math.cos(toRad(brg)), e = d * Math.sin(toRad(brg));
  return { lat: p.lat + n / M, lng: p.lng + e / (M * Math.cos(toRad(p.lat))) };
}
// east/north metres from a to b
function vec(a, b) { return { e: (b.lng - a.lng) * M * Math.cos(toRad(a.lat)), n: (b.lat - a.lat) * M }; }
function distBrg(a, b) { const v = vec(a, b); return { d: Math.hypot(v.e, v.n), b: norm360(toDeg(Math.atan2(v.e, v.n))) }; }
const DIRS = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
const dirName = b => DIRS[Math.round(norm360(b) / 45) % 8];
const sideText = x => x >= 1 ? `오른쪽 ${Math.round(x)}m` : x <= -1 ? `왼쪽 ${Math.round(-x)}m` : '가운데';

let toastT;
function toast(msg, ms = 2800) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
function pill(id, text, cls) { const p = $(id); p.textContent = text; p.className = 'pill' + (cls ? ' ' + cls : ''); }

// ---------- state ----------
const S = {
  shots: store.get('bf.shots', []).filter(s => s.video),   // earlier manual-aim shots are dropped
  pos: null, heading: null, hMode: null, camElev: null, cur: null, view: 'home',
};
function save() {
  if (S.shots.length > 200) S.shots = S.shots.slice(-200);
  store.set('bf.shots', S.shots);
}

// ---------- landing area ----------
function predict(s) {
  const v = s.video;
  const dist = Math.max(5, v.dist + (s.adjD || 0)), angle = norm360(v.bearing + (s.adjA || 0));
  return { dist, angle, sA: v.sA, sC: v.sC, center: offset(s.tee, angle, dist) };
}
function ellipse(p, k) {
  const pts = [], f = toRad(p.angle), c = p.center, kx = M * Math.cos(toRad(c.lat));
  for (let i = 0; i < 48; i++) {
    const t = i / 48 * 2 * Math.PI, al = k * p.sA * Math.cos(t), cr = k * p.sC * Math.sin(t);
    const n = al * Math.cos(f) - cr * Math.sin(f), e = al * Math.sin(f) + cr * Math.cos(f);
    pts.push([c.lat + n / M, c.lng + e / kx]);
  }
  return pts;
}
// 0 at centre, 1 on the inner ellipse, 4 on the outer one
function ellQ(p, pt) {
  const v = vec(p.center, pt), f = toRad(p.angle);
  const al = v.n * Math.cos(f) + v.e * Math.sin(f), cr = v.e * Math.cos(f) - v.n * Math.sin(f);
  return (al / p.sA) ** 2 + (cr / p.sC) ** 2;
}

// ---------- map ----------
const map = L.map('map', { zoomControl: false }).setView([36.5, 127.8], 7);
const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  { maxZoom: 21, maxNativeZoom: 19, crossOrigin: true, attribution: 'Esri, Maxar, Earthstar Geographics' });
const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  { maxZoom: 21, maxNativeZoom: 19, attribution: '&copy; OpenStreetMap' });
sat.addTo(map);
const mapRO = new ResizeObserver(() => map.invalidateSize());
mapRO.observe($('map'));
L.control.layers({ '위성': sat, '일반 지도': osm }, null, { position: 'topright' }).addTo(map);

const lay = {
  meAcc: L.circle([0, 0], { radius: 1, color: '#2f80ff', weight: 1, fillOpacity: 0.12, interactive: false }),
  me: L.circleMarker([0, 0], { radius: 8, color: '#fff', weight: 3, fillColor: '#2f80ff', fillOpacity: 1, interactive: false }),
  tee: L.marker([0, 0], { draggable: true, icon: L.divIcon({ className: 'tee', iconSize: [20, 20] }) }),
  line: L.polyline([], { color: '#fff', weight: 2, dashArray: '6 6', interactive: false }),
  e2: L.polygon([], { color: '#ffd400', weight: 2, fillOpacity: 0.12, interactive: false }),
  e1: L.polygon([], { color: '#ffd400', weight: 2, fillOpacity: 0.28, interactive: false }),
  flag: L.marker([0, 0], { draggable: true, icon: L.divIcon({ className: 'flag', html: '<i></i>', iconSize: [30, 40], iconAnchor: [4, 38] }) }),
};
const on = (l, v) => v ? l.addTo(map) : l.remove();

function draw(fit) {
  const s = S.view === 'find' ? S.cur : null;
  for (const k of ['tee', 'line', 'e2', 'e1', 'flag']) on(lay[k], !!s);
  if (!s) return null;
  const p = predict(s);
  lay.tee.setLatLng(s.tee);
  lay.line.setLatLngs([s.tee, p.center]);
  const outer = ellipse(p, 2);
  lay.e2.setLatLngs(outer); lay.e1.setLatLngs(ellipse(p, 1)); lay.flag.setLatLng(p.center);
  if (fit) map.fitBounds(L.latLngBounds([s.tee, ...outer]), { padding: [24, 24], maxZoom: 19 });
  return p;
}
function refresh() { draw(false); if (S.view === 'find') updateFind(); }

lay.tee.on('dragend', () => {
  const ll = lay.tee.getLatLng();
  S.cur.tee = { lat: ll.lat, lng: ll.lng, acc: S.cur.tee.acc };
  save(); refresh();
});
lay.flag.on('dragend', () => {
  const s = S.cur, ll = lay.flag.getLatLng();
  const base = predict({ ...s, adjA: 0, adjD: 0 }), db = distBrg(s.tee, ll);
  s.adjA = norm180(db.b - base.angle); s.adjD = db.d - base.dist;
  save(); refresh();
});
map.on('click', e => {
  if (!S.pos || S.pos.manual) {
    S.pos = { lat: e.latlng.lat, lng: e.latlng.lng, acc: 5, manual: true };
    onPos();
    toast('GPS가 없어 지도에서 누른 곳을 내 위치로 써요');
  }
});

// ---------- GPS ----------
let firstFix = true;
function onPos() {
  const p = S.pos;
  if (p.manual) pill('gpsStat', '위치 수동', 'warn');
  else pill('gpsStat', `GPS ±${Math.round(p.acc)}m`, p.acc <= 10 ? 'ok' : p.acc <= 25 ? 'warn' : 'bad');
  lay.me.setLatLng(p).addTo(map);
  lay.meAcc.setLatLng(p).setRadius(p.acc).addTo(map);
  if (firstFix) { firstFix = false; if (S.view !== 'find') map.setView(p, 18); }
  if (S.view === 'find') updateFind();
}
// ?demo=lat,lng uses a fixed position (testing on a PC)
const demo = (new URLSearchParams(location.search).get('demo') || '').split(',').map(Number);
if (demo.length === 2 && demo.every(Number.isFinite)) {
  S.pos = { lat: demo[0], lng: demo[1], acc: 5, manual: true };
  setTimeout(onPos, 0);
} else if ('geolocation' in navigator) {
  navigator.geolocation.watchPosition(
    p => { S.pos = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, manual: false }; onPos(); },
    err => { if (!S.pos) pill('gpsStat', err.code === 1 ? '위치 권한 없음' : 'GPS 신호 없음', 'bad'); },
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
} else pill('gpsStat', 'GPS 없음', 'bad');

// ---------- compass and tilt ----------
let sx = 0, sy = 0, oriQueued = false;
function onOri(e, abs) {
  let h;
  if (e.beta != null && e.gamma != null) // elevation of the back camera's view line
    S.camElev = toDeg(Math.asin(Math.max(-1, Math.min(1, -Math.cos(toRad(e.beta)) * Math.cos(toRad(e.gamma))))));
  if (e.webkitCompassHeading != null) { h = e.webkitCompassHeading; S.hMode = 'flat'; } // iPhone
  else {
    if (!abs || e.alpha == null) return;
    const x = toRad(e.beta || 0), y = toRad(e.gamma || 0), z = toRad(e.alpha);
    const cX = Math.cos(x), cY = Math.cos(y), cZ = Math.cos(z), sX = Math.sin(x), sY = Math.sin(y), sZ = Math.sin(z);
    // direction the back camera looks at, projected on the ground
    const Vx = -cZ * sY - sZ * sX * cY, Vy = -sZ * sY + cZ * sX * cY;
    if (Math.hypot(Vx, Vy) > 0.6) { h = toDeg(Math.atan2(Vx, Vy)); S.hMode = 'cam'; }
    else { h = 360 - e.alpha - ((screen.orientation && screen.orientation.angle) || 0); S.hMode = 'flat'; }
  }
  const r = toRad(h);
  sx = sx * 0.8 + Math.cos(r) * 0.2; sy = sy * 0.8 + Math.sin(r) * 0.2;
  S.heading = norm360(toDeg(Math.atan2(sy, sx)));
  if (!oriQueued) { oriQueued = true; requestAnimationFrame(oriUI); }
}
function oriUI() {
  oriQueued = false;
  pill('cmpStat', `나침반 ${Math.round(S.heading)}°`, 'ok');
  if (S.view === 'find') rotateArrow();
}
if ('ondeviceorientationabsolute' in window) addEventListener('deviceorientationabsolute', e => onOri(e, true));
else addEventListener('deviceorientation', e => onOri(e, e.absolute === true));
function askOri() {
  if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission)
    DeviceOrientationEvent.requestPermission().catch(() => {});
}

// ---------- views ----------
let wake = null;
function show(v) {
  if (S.view === 'video' && v !== 'video') stopTracer();
  S.view = v;
  for (const [id, name] of [['vHome', 'home'], ['vFind', 'find'], ['vSet', 'set'], ['vVideo', 'video']]) $(id).hidden = name !== v;
  document.body.dataset.view = v;
  $('sheet').scrollTop = 0;
  if (v === 'home') renderHist();
  if (v === 'find') {
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then(w => { wake = w; }).catch(() => {});
  } else if (wake) { wake.release().catch(() => {}); wake = null; }
  map.invalidateSize();
  draw(v === 'find');
  if (v === 'find') updateFind();
}

// --- home ---
function fmtTime(t) { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; }
function renderHist() {
  const list = S.shots.slice(-8).reverse();
  $('hist').innerHTML = list.length ? list.map(s => {
    let st = '찾는 중';
    if (s.found) st = `찾음 · 예측과 ${s.err}m 차이`;
    else if (s.lost) st = '못 찾음';
    return `<li><div>${fmtTime(s.t)} · 캐리 ${Math.round(s.video.carry)}m · ${sideText(s.video.lateral)}<small>${st}</small></div><button data-id="${s.id}">지도</button></li>`;
  }).join('') : '<li><div><small>아직 기록이 없어요.</small></div></li>';
}
$('hist').addEventListener('click', e => {
  const b = e.target.closest('button[data-id]'); if (!b) return;
  const s = S.shots.find(x => x.id === b.dataset.id); if (!s) return;
  S.cur = s; show('find');
});

// --- find ---
let target = null;
function updateFind() {
  const s = S.cur; if (!s) return;
  const p = predict(s);
  if (!S.pos) { $('fDist').textContent = '-- m'; $('fState').textContent = '위치를 기다리는 중'; target = null; rotateArrow(); return; }
  const db = distBrg(S.pos, p.center), q = ellQ(p, S.pos);
  target = db.b;
  $('fDist').textContent = `${Math.round(db.d)} m`;
  $('fState').textContent = q <= 1 ? '가능성이 가장 높은 구역이에요. 천천히 둘러보세요.'
    : q <= 4 ? '탐색 범위 안이에요. 진한 노란 구역 쪽으로 가 보세요.'
    : `깃발까지 ${dirName(db.b)}쪽으로 가세요.`;
  rotateArrow();
}
function rotateArrow() {
  const a = $('arrow');
  if (S.heading == null || target == null) { a.classList.add('off'); a.style.transform = ''; return; }
  a.classList.remove('off');
  a.style.transform = `rotate(${norm180(target - S.heading)}deg)`;
}
for (const b of document.querySelectorAll('.adj button')) {
  b.addEventListener('click', () => {
    const s = S.cur; if (!s) return;
    if (b.dataset.a) s.adjA = (s.adjA || 0) + Number(b.dataset.a);
    if (b.dataset.d) s.adjD = (s.adjD || 0) + Number(b.dataset.d);
    save(); refresh();
  });
}
$('btnFound').addEventListener('click', () => {
  const s = S.cur; if (!s) return;
  if (!S.pos) { toast('내 위치를 아직 몰라요'); return; }
  const p = predict(s);
  s.found = { lat: S.pos.lat, lng: S.pos.lng }; s.lost = false;
  s.err = Math.round(distBrg(p.center, s.found).d);
  save();
  toast(`예측과 ${s.err}m 차이났어요. 기록해 둘게요.`, 4000);
  show('home');
});
$('btnLost').addEventListener('click', () => { if (S.cur) { S.cur.lost = true; save(); } show('home'); });
$('btnHome').addEventListener('click', () => show('home'));

// --- settings ---
$('btnSet').addEventListener('click', () => show(S.view === 'set' ? 'home' : 'set'));
$('btnSetClose').addEventListener('click', () => show('home'));
$('btnReset').addEventListener('click', () => {
  if (!confirm('샷 기록을 모두 지울까요? 되돌릴 수 없어요.')) return;
  S.shots = []; save(); toast('기록을 지웠어요');
});

// ---------- offline map tiles ----------
function tileXY(lat, lng, z) {
  const n = 2 ** z, r = toRad(lat);
  return { x: Math.floor((lng + 180) / 360 * n), y: Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n) };
}
$('btnCache').addEventListener('click', async () => {
  if (!navigator.serviceWorker || !navigator.serviceWorker.controller) { toast('이 브라우저에서는 지도 저장을 못 해요. 새로고침 후 다시 시도해 주세요.'); return; }
  if (!S.pos) { toast('내 위치를 아직 몰라요'); return; }
  const c = S.pos, R = 700, urls = [];
  for (let z = 15; z <= 19; z++) {
    const a = tileXY(c.lat + R / M, c.lng - R / (M * Math.cos(toRad(c.lat))), z);
    const b = tileXY(c.lat - R / M, c.lng + R / (M * Math.cos(toRad(c.lat))), z);
    for (let x = a.x; x <= b.x; x++) for (let y = a.y; y <= b.y; y++)
      urls.push(`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`);
  }
  const btn = $('btnCache'); btn.disabled = true;
  let done = 0, fail = 0;
  const worker = async () => {
    while (urls.length) {
      const u = urls.pop();
      try { const r = await fetch(u, { mode: 'cors' }); if (!r.ok) fail++; } catch { fail++; }
      done++;
      if (done % 20 === 0) btn.textContent = `지도 저장 중… ${done}장`;
    }
  };
  const total = urls.length;
  await Promise.all(Array.from({ length: 6 }, worker));
  btn.disabled = false; btn.textContent = '이 근처 위성 지도 저장 (전파 약한 곳 대비)';
  toast(fail ? `${total - fail}/${total}장 저장했어요` : `반경 ${R}m 지도 ${total}장을 저장했어요`, 4000);
});

// ---------- video ----------
const V = { aim: null, w: 0, h: 0, fps: 0, n: 0, frame: 0, hint: null, cache: new Map(), est: null, track: null, clip: null };
const vid = $('vidEl'), vcan = $('vidCanvas'), vctx = vcan.getContext('2d');
const work = document.createElement('canvas');
let wctx = null, busy = false;

function vidMsg(t) { $('vidMsg').textContent = t; }
function seekTime(t) {
  return new Promise(res => {
    if (Math.abs(vid.currentTime - t) < 1e-4) return res();
    const done = () => { vid.removeEventListener('seeked', done); res(); };
    vid.addEventListener('seeked', done);
    vid.currentTime = t;
  });
}
const seekFrame = i => seekTime(Math.min(vid.duration - 0.001, (i + 0.5) / V.fps));
async function getFrame(i) {
  if (V.cache.has(i)) return V.cache.get(i);
  await seekFrame(i);
  wctx.drawImage(vid, 0, 0, V.w, V.h);
  const px = wctx.getImageData(0, 0, V.w, V.h).data, n = V.w * V.h, data = new Uint8Array(n);
  for (let k = 0, j = 0; k < n; k++, j += 4) { const r = px[j], g = px[j + 1], b = px[j + 2]; data[k] = r < g ? (r < b ? r : b) : (g < b ? g : b); }
  const m = { data, w: V.w, h: V.h };
  V.cache.set(i, m);
  if (V.cache.size > 4) V.cache.delete(V.cache.keys().next().value);
  return m;
}
async function detectFps() {
  const typed = Number($('vidFps').value);
  if (typed > 0) return typed;
  if (!vid.requestVideoFrameCallback) return 30;
  const times = [];
  await new Promise(res => {
    const stop = setTimeout(res, 2500);
    const cb = (now, md) => { times.push(md.mediaTime); if (times.length < 20) vid.requestVideoFrameCallback(cb); else { clearTimeout(stop); res(); } };
    vid.requestVideoFrameCallback(cb);
    vid.currentTime = 0;
    vid.play().catch(() => { clearTimeout(stop); res(); });
  });
  vid.pause();
  if (times.length < 5) {
    // playback was blocked: step through the first frames by seeking instead
    times.length = 0;
    for (let k = 1; k <= 14; k++) {
      const mt = await new Promise(res => {
        const stop = setTimeout(() => res(null), 400);
        vid.requestVideoFrameCallback((now, md) => { clearTimeout(stop); res(md.mediaTime); });
        vid.currentTime = k * 0.006;
      });
      if (mt != null && !times.includes(mt)) times.push(mt);
    }
    times.sort((a, b) => a - b);
  }
  let d = Infinity;
  for (let k = 1; k < times.length; k++) { const x = times[k] - times[k - 1]; if (x > 0.002 && x < d) d = x; }
  if (!isFinite(d)) return 30;
  const f = 1 / d, std = [24, 25, 30, 48, 50, 60, 90, 120, 240];
  return std.reduce((a, b) => Math.abs(b - f) < Math.abs(a - f) ? b : a);
}
function drawPreview() {
  vctx.drawImage(vid, 0, 0, vcan.width, vcan.height);
  if (V.hint) {
    const k = vcan.width / V.w;
    vctx.strokeStyle = '#ffd400'; vctx.lineWidth = Math.max(2, vcan.width / 400);
    vctx.beginPath(); vctx.arc(V.hint[0] * k, V.hint[1] * k, vcan.width / 60, 0, 2 * Math.PI); vctx.stroke();
  }
}
async function showFrame(i) { V.frame = i; await seekFrame(i); drawPreview(); }

function setStage(stage) {
  const picking = stage === 'pick';
  $('vidTitle').textContent = picking ? '공 지정' : '결과';
  $('vidSlider').hidden = !picking;
  $('vidRun').hidden = !picking;
  $('vidResult').hidden = picking;
}
async function loadVideo(file) {
  if (!file) return;
  stopTracer();
  V.cache.clear(); V.hint = null; V.est = null; V.track = null; V.clip = null;
  $('vidSave').textContent = '영상 저장·공유';
  show('video'); setStage('pick');
  $('vidRun').disabled = true;
  vidMsg('영상을 여는 중…');
  if (vid.src) URL.revokeObjectURL(vid.src);
  vid.src = URL.createObjectURL(file);
  try {
    await new Promise((res, rej) => { vid.onloadeddata = res; vid.onerror = () => rej(new Error('decode')); });
  } catch { vidMsg('이 영상을 열 수 없어요. 핸드폰 기본 카메라로 찍은 영상을 써 주세요.'); return; }
  V.w = vid.videoWidth; V.h = vid.videoHeight;
  work.width = V.w; work.height = V.h;
  wctx = work.getContext('2d', { willReadFrequently: true });
  const long = 1280, k = Math.min(1, long / Math.max(V.w, V.h));
  vcan.width = Math.round(V.w * k); vcan.height = Math.round(V.h * k);
  V.fps = await detectFps();
  V.n = Math.max(1, Math.floor(vid.duration * V.fps));
  $('vidSlider').max = V.n - 1; $('vidSlider').value = 0;
  await showFrame(0);
  vidMsg(`(${V.w}×${V.h}, 초당 ${V.fps}프레임) 슬라이더로 공이 티 위에 있는 장면(치기 전)을 고른 뒤, 화면에서 공을 눌러 주세요.`);
}
function captureAim() {
  askOri();
  V.aim = S.pos ? { heading: S.heading, elev: S.camElev, pos: { lat: S.pos.lat, lng: S.pos.lng, acc: S.pos.acc } } : null;
}
$('recLabel').addEventListener('click', captureAim);
$('vidRec').addEventListener('change', e => { loadVideo(e.target.files[0]); e.target.value = ''; });
$('vidPick').addEventListener('change', e => { V.aim = null; loadVideo(e.target.files[0]); e.target.value = ''; });
$('vidSlider').addEventListener('input', e => { if (!busy) showFrame(Number(e.target.value)); });
vcan.addEventListener('click', e => {
  if (busy || !V.w || V.est) return;
  const r = vcan.getBoundingClientRect();
  V.hint = [(e.clientX - r.left) / r.width * V.w, (e.clientY - r.top) / r.height * V.h];
  drawPreview();
  $('vidRun').disabled = false;
  vidMsg('좋아요. "분석 시작"을 누르세요.');
});
const VID_ERR = {
  noball: '공을 찾지 못했어요. 공이 티 위에 있는 장면에서 공을 정확히 눌러 주세요.',
  noimpact: '공이 맞는 순간을 찾지 못했어요. 치기 전 장면을 골랐는지 확인해 주세요.',
  tooearly: '치기 직전 장면을 골랐어요. 0.5초 이상 앞 장면으로 옮겨 주세요.',
  shorttrack: '날아가는 공을 충분히 따라가지 못했어요. 핸드폰을 고정하고, 하늘이 보이게 찍어 주세요.',
};
$('vidRun').addEventListener('click', async () => {
  if (busy || !V.hint) return;
  busy = true; $('vidRun').disabled = true; $('vidProg').hidden = false;
  const bar = $('vidBar');
  const pitch = V.aim ? pitchFor(V.aim) : (Number($('vidPitch').value) || 0);
  try {
    vidMsg('공이 맞는 순간을 찾는 중…');
    const tr = await BFVideo.track({
      getFrame, nFrames: V.n, startFrame: V.frame, hint: V.hint, fps: V.fps,
      onProgress: (stage, f) => {
        bar.style.width = `${Math.round((stage === 'impact' ? f * 0.3 : 0.3 + f * 0.6) * 100)}%`;
        if (stage === 'track') vidMsg('날아가는 공을 따라가는 중…');
      },
    });
    vidMsg('나머지 비행을 계산하는 중…');
    await new Promise(r => setTimeout(r, 30));
    const est = BFVideo.estimate(tr, { w: V.w, h: V.h, fps: V.fps, hfov: fovFor(V.w, V.h), pitch });
    bar.style.width = '100%';
    V.track = tr; V.est = est; V.cache.clear();
    prepareTracer();
    setStage('result');
    renderStats();
    vidMsg('');
    playTracer();
  } catch (err) {
    vidMsg(VID_ERR[err.message] || `분석 중 문제가 생겼어요 (${err.message})`);
  } finally {
    busy = false; $('vidRun').disabled = false; $('vidProg').hidden = true;
  }
});

function statsHTML(est) {
  const L = est.landing, p = est.params;
  const items = [
    ['캐리', `${Math.round(L.carry)}m`], ['방향', sideText(L.lateral)], ['볼 스피드', `${Math.round(p.speed * 3.6)}km/h`],
    ['발사각', `${p.elev.toFixed(1)}°`], ['최고 높이', `${Math.round(L.apex)}m`], ['체공 시간', `${L.time.toFixed(1)}초`],
  ];
  return items.map(([k, v]) => `<div><small>${k}</small><b>${v}</b></div>`).join('');
}
function renderStats() { $('stats').innerHTML = statsHTML(V.est); }

// ---------- tracer drawing (shared by video and live modes) ----------
// T0: time of impact on the clock the caller uses (seconds); sim time t = clock - T0
function makeTracer(est, T0) {
  const ts = est.path.ts;
  return { est, T0, ts, tLand: ts[ts.length - 1], proj: est.path.ps.map(q => BFVideo.project(est.cam, [q[0], q[1], q[2] + BFVideo.RADIUS])) };
}
function drawTracerOn(ctx, can, srcW, T, t) {
  if (t <= 0) return;
  const k = can.width / srcW, lw = Math.max(3, Math.min(can.width, can.height) * 0.007);
  const pts = [];
  for (let i = 0; i < T.ts.length && T.ts[i] <= t; i += 2) if (T.proj[i][2] > 0.3) pts.push(T.proj[i]);
  const j = T.ts.findIndex(x => x > t);
  if (j > 0) {
    const f = (t - T.ts[j - 1]) / (T.ts[j] - T.ts[j - 1]), a = T.proj[j - 1], b = T.proj[j];
    if (a[2] > 0.3 && b[2] > 0.3) pts.push([a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1]), 1]);
  }
  if (pts.length < 2) return;
  const path = () => { ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0] * k, p[1] * k) : ctx.moveTo(p[0] * k, p[1] * k)); };
  ctx.save();
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.shadowColor = 'rgba(214,255,90,0.95)'; ctx.shadowBlur = lw * 4;
  ctx.strokeStyle = 'rgba(214,255,90,0.45)'; ctx.lineWidth = lw * 3; path(); ctx.stroke();
  ctx.shadowBlur = lw * 1.5;
  ctx.strokeStyle = '#f6ffc8'; ctx.lineWidth = lw; path(); ctx.stroke();
  ctx.restore();
}
function drawCardOn(ctx, can, T, t) {
  const est = T.est, L = est.landing, W = can.width, H = can.height;
  const fs = Math.round(Math.min(W, H) * 0.045), pad = fs * 0.6;
  const lines = t >= T.tLand
    ? [[`캐리 ${Math.round(L.carry)}m`, 1.35], [`${sideText(L.lateral)} · 최고 ${Math.round(L.apex)}m`, 0.85]]
    : [[`볼 스피드 ${Math.round(est.params.speed * 3.6)}km/h`, 1], [`발사각 ${est.params.elev.toFixed(1)}°`, 0.85]];
  ctx.save();
  let w = 0, h = pad;
  for (const [s, z] of lines) { ctx.font = `800 ${fs * z}px "Noto Sans KR", sans-serif`; w = Math.max(w, ctx.measureText(s).width); h += fs * z * 1.3; }
  ctx.fillStyle = 'rgba(8,40,28,0.72)';
  ctx.beginPath(); ctx.roundRect(pad, pad, w + pad * 2, h + pad * 0.4, fs * 0.4); ctx.fill();
  let yy = pad + pad * 0.6;
  for (const [s, z] of lines) {
    ctx.font = `800 ${fs * z}px "Noto Sans KR", sans-serif`; ctx.fillStyle = z > 1 ? '#ffd400' : '#ffffff';
    ctx.textBaseline = 'top'; ctx.fillText(s, pad * 2, yy); yy += fs * z * 1.3;
  }
  ctx.font = `600 ${fs * 0.55}px "Noto Sans KR", sans-serif`; ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.textBaseline = 'bottom';
  ctx.fillText('볼파인더', W - pad - ctx.measureText('볼파인더').width, H - pad * 0.6);
  ctx.restore();
}
function pickMime() {
  return ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}
function clipFile(blob) {
  const ext = blob.type.includes('mp4') ? 'mp4' : 'webm', d = new Date();
  return new File([blob], `ballfinder-${d.getMonth() + 1}${String(d.getDate()).padStart(2, '0')}-${d.getHours()}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}.${ext}`, { type: blob.type });
}
const canShareFile = f => !!(navigator.canShare && navigator.canShare({ files: [f] }));
async function shareClip(file) {
  try {
    if (canShareFile(file)) { await navigator.share({ files: [file], title: '볼파인더 샷' }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast('영상을 저장했어요');
}
// a landing estimate plus where the camera stood -> a shot on the map
function saveShot(est, aim) {
  if (!aim) {
    if (!S.pos) { toast('내 위치를 몰라서 지도에 찍을 수 없어요'); return null; }
    aim = { heading: S.heading, pos: { lat: S.pos.lat, lng: S.pos.lng, acc: S.pos.acc } };
    toast('촬영 위치를 몰라서 지금 위치와 핸드폰 방향을 기준으로 찍었어요', 4500);
  }
  const H0 = aim.heading != null ? aim.heading : 0;
  const lat = est.landing.lateral, fwd = est.landing.forward;
  const phi = Math.atan2(lat, fwd), dist = Math.hypot(lat, fwd);
  const C = est.spreadCov, q = (a, b) => a * (C[0][0] * a + C[0][1] * b) + b * (C[1][0] * a + C[1][1] * b);
  const sA = Math.sqrt(Math.max(1, q(Math.sin(phi), Math.cos(phi))));
  const sC = Math.sqrt(Math.max(1, q(Math.cos(phi), -Math.sin(phi))) + (dist * Math.tan(toRad(COMPASS_ERR))) ** 2);
  const bearing = norm360(H0 + toDeg(phi));
  const shot = { id: Date.now().toString(36), t: Date.now(), tee: { lat: aim.pos.lat, lng: aim.pos.lng, acc: aim.pos.acc || 5 },
    adjA: 0, adjD: 0, video: { bearing, dist, sA, sC, carry: est.landing.carry, lateral: lat } };
  S.shots.push(shot); save();
  return shot;
}
const pitchFor = aim => {
  const typed = $('vidPitch').value.trim();
  return typed !== '' ? Number(typed) : (aim && aim.elev != null ? aim.elev : (S.camElev != null ? S.camElev : 0));
};
const fovFor = (w, h) => {
  const fov = Number($('vidFov').value) || 69;
  // the setting is for landscape; a portrait picture sees the narrow side across its width
  return h > w ? 2 * toDeg(Math.atan(Math.tan(toRad(fov / 2)) * Math.min(w, h) / Math.max(w, h))) : fov;
};

// ---------- video playback with the tracer ----------
let TR = { playing: false, finish: null };
function prepareTracer() {
  TR = { ...makeTracer(V.est, V.track.gone / V.fps - V.est.params.tau), playing: false, finish: null }; // frame i is shown from i/fps
}
function stopTracer() { if (TR.playing && TR.finish) TR.finish(); }
async function playTracer(record = false) {
  stopTracer();
  if (!V.est) return null;
  const start = Math.max(0, TR.T0 - 1.2), hold = 2.2;
  vid.pause();
  await seekTime(start);
  let recorder = null, chunks = [], mime = '';
  if (record) {
    mime = pickMime();
    recorder = new MediaRecorder(vcan.captureStream(30), mime ? { mimeType: mime, videoBitsPerSecond: 8e6 } : {});
    recorder.ondataavailable = e => e.data.size && chunks.push(e.data);
    recorder.start(200);
  }
  TR.playing = true;
  return new Promise(resolve => {
    let frozenAt = null, wall0 = 0, ended = false;
    TR.finish = () => {
      if (ended) return; ended = true;
      TR.playing = false; TR.finish = null; vid.pause();
      if (recorder) { recorder.onstop = () => resolve(new Blob(chunks, { type: (mime || 'video/webm').split(';')[0] })); recorder.stop(); }
      else resolve(null);
    };
    const frame = () => {
      if (ended) return;
      let vt;
      if (frozenAt == null && !vid.ended && !vid.paused) vt = vid.currentTime;
      else {
        if (frozenAt == null) { frozenAt = vid.currentTime; wall0 = performance.now(); }
        vt = frozenAt + (performance.now() - wall0) / 1000;
      }
      const t = vt - TR.T0;
      // stop the video when the ball has landed; the last picture stays
      if (t >= TR.tLand && frozenAt == null) { vid.pause(); frozenAt = vid.currentTime; wall0 = performance.now(); }
      vctx.drawImage(vid, 0, 0, vcan.width, vcan.height);
      drawTracerOn(vctx, vcan, V.w, TR, Math.min(t, TR.tLand));
      if (t > 0) drawCardOn(vctx, vcan, TR, t);
      if (t > TR.tLand + hold) { TR.finish(); return; }
      requestAnimationFrame(frame);
    };
    vid.play().then(() => requestAnimationFrame(frame)).catch(() => { frozenAt = start; wall0 = performance.now(); requestAnimationFrame(frame); });
  });
}
$('vidReplay').addEventListener('click', () => { if (!busy) playTracer(); });
$('vidSave').addEventListener('click', async () => {
  if (busy || !V.est) return;
  if (V.clip) { shareClip(V.clip); return; }
  if (!window.MediaRecorder || !vcan.captureStream) { toast('이 브라우저에서는 영상 저장을 못 해요'); return; }
  busy = true; $('vidSave').disabled = true; $('vidSave').textContent = '영상 만드는 중…';
  try {
    V.clip = clipFile(await playTracer(true));
    $('vidSave').textContent = canShareFile(V.clip) ? '만든 영상 공유하기' : '만든 영상 저장하기';
    toast('영상이 준비됐어요. 버튼을 한 번 더 누르세요.', 3500);
  } catch (e) {
    toast('영상을 만들지 못했어요');
    $('vidSave').textContent = '영상 저장·공유';
  } finally { busy = false; $('vidSave').disabled = false; }
});
$('vidGo').addEventListener('click', () => {
  if (!V.est) return;
  const shot = saveShot(V.est, V.aim);
  if (shot) { S.cur = shot; show('find'); }
});
$('vidClose').addEventListener('click', () => show('home'));

// ---------- live mode: watch the ball through the camera ----------
// States: aim (tap the ball) -> armed (waiting for impact) -> post (collecting flight frames)
//         -> analyzing -> result (tracer runs in step with the real ball)
const LIVE_PRE = 24, LIVE_POST_S = 1.1, LIVE_MEM = 130e6;
const LV = {
  state: 'off', stream: null, fake: null, cam: $('liveCam'), can: $('liveCan'), ctx: null, W: 0, H: 0,
  crop: null, pctx: null, frames: [], free: [], ball: null, base: 0, thr: 0, goneN: 0, postLeft: 0, postN: 0,
  times: [], aim: null, tracer: null, est: null, rec: null, recChunks: [], recMime: '', recT0: 0, recStopAt: 0, clip: null,
  worker: null, lostAt: 0,
};
LV.ctx = LV.can.getContext('2d');
const procCan = document.createElement('canvas');
function liveMsg(t) { $('liveMsg').textContent = t; }
function liveFps() {
  const d = []; for (let k = 1; k < LV.times.length; k++) d.push(LV.times[k] - LV.times[k - 1]);
  if (d.length < 5) return 30;
  d.sort((a, b) => a - b);
  const f = 1000 / d[d.length >> 1];
  return [24, 25, 30, 48, 50, 60, 90, 120, 240].reduce((a, b) => Math.abs(b - f) < Math.abs(a - f) ? b : a);
}
function liveUI() {
  const res = LV.state === 'result';
  $('liveStats').hidden = !res; $('liveBtns').hidden = !res; $('liveNext').hidden = !res;
}
async function openLive() {
  askOri();
  $('live').hidden = false;
  LV.state = 'starting'; liveUI(); liveMsg('카메라를 켜는 중…');
  const qs = new URLSearchParams(location.search);
  const fakeUrl = qs.get('fakecam'), fakeStep = Number(qs.get('fakestep'));   // testing on a PC with a recorded video
  if (fakeUrl && fakeStep > 0) {
    // feeds the file frame by frame at an exact rate, with a simulated camera clock
    window._LV = LV;
    LV.cam.src = fakeUrl;
    await new Promise(r => LV.cam.addEventListener('loadeddata', r, { once: true }));
    LV.times = []; LV.W = 0;
    setLiveState('aim');
    const clock0 = performance.now();
    (async () => {
      for (let k = 0; LV.state !== 'off'; k++) {
        const tv = ((k + 0.25) / fakeStep) % LV.cam.duration;   // inside a frame, not on its boundary
        await new Promise(r => { LV.cam.addEventListener('seeked', r, { once: true }); LV.cam.currentTime = tv; });
        const sim = clock0 + k * 1000 / fakeStep;
        liveFrame(sim, { captureTime: sim }, true);
        await new Promise(r => setTimeout(r, 0));
      }
    })();
    return;
  }
  try {
    if (fakeUrl) {
      const fv = document.createElement('video');
      fv.src = fakeUrl; fv.muted = true; fv.loop = true; fv.playsInline = true;
      await fv.play();
      LV.fake = fv; LV.stream = fv.captureStream();
      window._LV = LV;
    } else {
      LV.stream = await navigator.mediaDevices.getUserMedia({ audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } } });
    }
  } catch {
    liveMsg('카메라를 쓸 수 없어요. 브라우저의 카메라 권한을 허용해 주세요.');
    return;
  }
  LV.cam.srcObject = LV.stream;
  await LV.cam.play().catch(() => {});
  if (!LV.cam.videoWidth) await new Promise(r => LV.cam.addEventListener('loadedmetadata', r, { once: true }));
  if (navigator.wakeLock) navigator.wakeLock.request('screen').then(w => { LV.wake = w; }).catch(() => {});
  LV.times = [];
  setLiveState('aim');
  LV.cam.requestVideoFrameCallback(liveFrame);
}
function closeLive() {
  LV.state = 'off';
  stopRec(false);
  if (LV.recStream) { LV.recStream.getTracks().forEach(t => t.stop()); LV.recStream = null; }
  if (LV.stream) LV.stream.getTracks().forEach(t => t.stop());
  if (LV.fake) { LV.fake.pause(); LV.fake.removeAttribute('src'); LV.fake.load(); LV.fake = null; }
  LV.stream = null; LV.cam.srcObject = null;
  if (LV.wake) { LV.wake.release().catch(() => {}); LV.wake = null; }
  recycleFrames(); LV.free = [];
  $('live').hidden = true;
  renderHist();
}
function setLiveState(st, msg) {
  LV.state = st; liveUI();
  const m = {
    aim: '삼각대에 세우고, 화면에서 티 위의 공을 눌러 주세요.',
    armed: '준비됐어요. 치면 바로 따라가요. (다른 공을 지정하려면 화면을 다시 누르세요)',
    post: '공을 따라가는 중…',
    analyzing: '떨어질 곳을 계산하는 중…',
  }[st];
  if (msg || m) liveMsg(msg || m);
}
function recycleFrames() { for (const f of LV.frames) LV.free.push(f.data); LV.frames = []; }
function cropFor(u, v) {
  // only the part of the picture the ball can cross in its first second: keeps each frame cheap
  const W = LV.W, H = LV.H, L = Math.max(W, H), half = 0.2 * L;
  const x0 = Math.max(0, Math.round(u - half)), x1 = Math.min(W, Math.round(u + half));
  const y0 = Math.max(0, Math.round(v - 0.6 * L)), y1 = Math.min(H, Math.round(v + 0.04 * L));
  return { x0, y0, w: x1 - x0, h: y1 - y0 };
}
function grab(t) {
  const c = LV.crop, n = c.w * c.h;
  LV.pctx.drawImage(LV.cam, c.x0, c.y0, c.w, c.h, 0, 0, c.w, c.h);
  const px = LV.pctx.getImageData(0, 0, c.w, c.h).data;
  let data = LV.free.pop();
  if (!data || data.length !== n) data = new Uint8Array(n);
  for (let k = 0, j = 0; k < n; k++, j += 4) { const r = px[j], g = px[j + 1], b = px[j + 2]; data[k] = r < g ? (r < b ? r : b) : (g < b ? g : b); }
  // the same picture twice (a repeated camera frame) would look like a ball that stopped: drop it
  let sig = 0; for (let k = 0; k < n; k += 509) sig = (sig * 31 + data[k]) | 0;
  const prev = LV.frames[LV.frames.length - 1];
  if (prev && prev.sig === sig) { LV.free.push(data); return null; }
  const f = { data, w: c.w, h: c.h, t, sig };
  LV.frames.push(f);
  return f;
}
function liveArm(u, v) {
  LV.crop = cropFor(u, v);
  procCan.width = LV.crop.w; procCan.height = LV.crop.h;
  LV.pctx = procCan.getContext('2d', { willReadFrequently: true });
  recycleFrames(); LV.free = [];
  const f = grab(performance.now());
  if (!f) return false;
  const hint = [u - LV.crop.x0, v - LV.crop.y0];
  const ball = BFVideo.findAddressBall(f, hint, Math.round(80 * Math.max(1, LV.W / 1920)));
  recycleFrames();
  if (!ball) { LV.ball = null; setLiveState('aim', '공을 찾지 못했어요. 티 위의 공을 정확히 눌러 주세요.'); return false; }
  LV.ball = ball; LV.hint = [u, v];
  LV.base = BFVideo.discMean(f, ball.u, ball.v, Math.max(1, ball.r * 0.6));
  LV.thr = ball.bg + 0.45 * (LV.base - ball.bg);
  LV.goneN = 0;
  const fps = liveFps();
  LV.postN = Math.max(20, Math.min(Math.round(LIVE_POST_S * fps), Math.floor(LIVE_MEM / (LV.crop.w * LV.crop.h)) - LIVE_PRE));
  LV.aim = S.pos ? { heading: S.heading, elev: S.camElev, pos: { lat: S.pos.lat, lng: S.pos.lng, acc: S.pos.acc } } : null;
  LV.tracer = null; LV.est = null; LV.clip = null;
  $('liveSave').textContent = '영상 저장·공유';
  startRec();
  setLiveState('armed');
  return true;
}
LV.can.addEventListener('click', e => {
  if (!['aim', 'armed'].includes(LV.state) || !LV.W) return;
  const r = LV.can.getBoundingClientRect(), sc = Math.min(r.width / LV.W, r.height / LV.H);
  const u = (e.clientX - r.left - (r.width - LV.W * sc) / 2) / sc, v = (e.clientY - r.top - (r.height - LV.H * sc) / 2) / sc;
  if (u < 0 || v < 0 || u > LV.W || v > LV.H) return;
  liveArm(u, v);
});
function liveFrame(now, md, stepped) {
  if (LV.state === 'off') return;
  if (!stepped) LV.cam.requestVideoFrameCallback(liveFrame);
  // camera capture time when it is on the page clock; some phones report another clock
  const t = md.captureTime > 0 && Math.abs(md.captureTime - now) < 1000 ? md.captureTime : (md.expectedDisplayTime || now);
  LV.times.push(t); if (LV.times.length > 40) LV.times.shift();
  if (LV.cam.videoWidth !== LV.W || LV.cam.videoHeight !== LV.H) {   // first frame or phone rotated
    LV.W = LV.cam.videoWidth; LV.H = LV.cam.videoHeight;
    LV.can.width = LV.W; LV.can.height = LV.H;
    if (LV.state !== 'starting' && LV.state !== 'aim') setLiveState('aim', '화면 방향이 바뀌었어요. 공을 다시 눌러 주세요.');
  }
  const ctx = LV.ctx;
  ctx.drawImage(LV.cam, 0, 0, LV.W, LV.H);
  if (LV.state === 'armed' || LV.state === 'post') {
    const f = grab(t);
    if (!f) { /* repeated frame */ }
    else if (LV.state === 'armed') {
      while (LV.frames.length > LIVE_PRE) LV.free.push(LV.frames.shift().data);
      const gone = BFVideo.discMean(f, LV.ball.u, LV.ball.v, Math.max(1, LV.ball.r * 0.6)) < LV.thr;
      LV.goneN = gone ? LV.goneN + 1 : 0;
      if (LV.goneN >= 3) { LV.postLeft = LV.postN; setLiveState('post'); }
      else if (now - LV.recT0 > 8000) startRec();   // restart while waiting, so the clip starts shortly before the swing
    } else if (--LV.postLeft <= 0) analyzeLive();
  }
  if ((LV.state === 'armed' || LV.state === 'aim') && LV.ball && LV.crop) {
    ctx.save(); ctx.strokeStyle = LV.state === 'armed' ? '#ffd400' : '#ffffff88'; ctx.lineWidth = Math.max(2, LV.W / 500);
    ctx.beginPath(); ctx.arc(LV.ball.u + LV.crop.x0, LV.ball.v + LV.crop.y0, Math.max(14, LV.ball.r * 3), 0, 2 * Math.PI); ctx.stroke(); ctx.restore();
  }
  if (LV.tracer) {
    const tt = (t - LV.tracer.T0) / 1000;
    drawTracerOn(ctx, LV.can, LV.W, LV.tracer, Math.min(tt, LV.tracer.tLand));
    if (tt > 0) drawCardOn(ctx, LV.can, LV.tracer, tt);
    if (LV.rec && LV.recStopAt && t > LV.recStopAt) stopRec(true);
  }
}
const LIVE_ERR = {
  noball: '공을 놓쳤어요. 티 위의 공을 다시 눌러 주세요.',
  shorttrack: '날아가는 공을 충분히 따라가지 못했어요. 핸드폰을 고정하고, 하늘이 보이게 세워 주세요.',
};
async function analyzeLive() {
  setLiveState('analyzing');
  const frames = LV.frames, crop = LV.crop, ball = LV.ball;
  LV.frames = [];
  if (window._LV) LV.debugFrames = frames.map(f => ({ ...f, data: f.data.slice() }));
  const dts = []; for (let k = 1; k < frames.length; k++) dts.push(frames[k].t - frames[k - 1].t);
  dts.sort((a, b) => a - b);
  const fpsTyped = Number($('vidFps').value);
  const fps = fpsTyped > 0 ? fpsTyped : [24, 25, 30, 48, 50, 60, 90, 120, 240].reduce((a, b) => Math.abs(b - 1000 / dts[dts.length >> 1]) < Math.abs(a - 1000 / dts[dts.length >> 1]) ? b : a);
  let tr;
  try {
    tr = await BFVideo.track({ getFrame: async i => frames[i], nFrames: frames.length, startFrame: 0, hint: [ball.u, ball.v],
      fps, frameTime: i => (frames[i].t - frames[0].t) / 1000 });
  } catch (err) {
    for (const f of frames) LV.free.push(f.data);
    if (LV.state !== 'analyzing') return;
    if (err.message === 'noimpact' || err.message === 'tooearly') { LV.goneN = 0; setLiveState('armed', '공이 가려졌던 것 같아요. 계속 기다려요.'); return; }
    setLiveState('aim', LIVE_ERR[err.message] || `분석 중 문제가 생겼어요 (${err.message})`);
    stopRec(false);
    return;
  }
  LV.lastTrack = { tr, frames: frames.map(f => f.t), fps };
  const impactT = frames[tr.gone].t;
  // back to full-picture coordinates
  // back to full-picture coordinates, with the real capture time of each point (frames can be dropped)
  const sh = p => ({ ...p, u: p.u + crop.x0, v: p.v + crop.y0 });
  const trFull = { gone: tr.gone, address: sh(tr.address),
    points: tr.points.map(p => ({ ...sh(p), time: (frames[p.frame].t - impactT) / 1000 })) };
  for (const f of frames) LV.free.push(f.data);
  const opts = { w: LV.W, h: LV.H, fps, hfov: fovFor(LV.W, LV.H), pitch: pitchFor(LV.aim) };
  let est;
  try { est = await runEstimate(trFull, opts); }
  catch (err) {
    if (LV.state !== 'analyzing') return;
    setLiveState('aim', LIVE_ERR[err.message] || `분석 중 문제가 생겼어요 (${err.message})`); stopRec(false); return;
  }
  if (LV.state !== 'analyzing') return;
  LV.est = est;
  LV.tracer = makeTracer(est, impactT - est.params.tau * 1000);
  LV.tracer.T0 = impactT - est.params.tau * 1000;   // milliseconds on the camera clock
  LV.recStopAt = LV.tracer.T0 + (LV.tracer.tLand + 2.5) * 1000;
  $('liveStats').innerHTML = statsHTML(est);
  setLiveState('result', `캐리 ${Math.round(est.landing.carry)}m · ${sideText(est.landing.lateral)} · 공을 ${est.trackTime.toFixed(2)}초 따라갔어요`);
}
function runEstimate(tr, opts) {
  if (!window.Worker) return Promise.resolve().then(() => BFVideo.estimate(tr, opts));
  if (!LV.worker) LV.worker = new Worker('worker.js');
  return new Promise((res, rej) => {
    LV.worker.onmessage = e => e.data.ok ? res(e.data.est) : rej(new Error(e.data.err));
    LV.worker.onerror = e => { e.preventDefault(); LV.worker = null; res(BFVideo.estimate(tr, opts)); };
    LV.worker.postMessage({ tr, opts });
  });
}
// One canvas stream for the whole session (a new one per recording leaks camera-sized buffers on phones).
// Formats are tried in order; one that fails is skipped from then on.
const REC_TYPES = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm', ''];
const recBad = new Set();
function startRec() {
  stopRec(false);
  LV.recErr = null;
  if (!window.MediaRecorder) { LV.recErr = '이 브라우저는 녹화 기능이 없어요'; return; }
  if (!LV.can.captureStream) { LV.recErr = '화면을 녹화할 수 없어요'; return; }
  if (!LV.recStream || LV.recStream.getVideoTracks().every(t => t.readyState === 'ended')) LV.recStream = LV.can.captureStream(30);
  for (const type of REC_TYPES) {
    if (recBad.has(type) || (type && !MediaRecorder.isTypeSupported(type))) continue;
    let rec;
    try {
      rec = new MediaRecorder(LV.recStream, type ? { mimeType: type, videoBitsPerSecond: 6e6 } : { videoBitsPerSecond: 6e6 });
      const chunks = [];
      rec.ondataavailable = e => e.data.size && chunks.push(e.data);
      rec.onerror = e => {
        recBad.add(type);
        LV.recErr = `녹화 오류 (${(e.error && e.error.name) || type || '기본 형식'})`;
        if (LV.rec === rec) { LV.rec = null; if (LV.state === 'armed') startRec(); }
      };
      rec.start(500);
      LV.rec = rec; LV.recChunks = chunks; LV.recMime = rec.mimeType || type;
      LV.recT0 = performance.now(); LV.recStopAt = 0;
      return;
    } catch (e) {
      recBad.add(type);
      LV.recErr = `녹화를 시작하지 못했어요 (${e.name})`;
    }
  }
}
function stopRec(keep) {
  const rec = LV.rec; if (!rec) return;
  LV.rec = null; LV.recStopAt = 0;
  const chunks = LV.recChunks, mime = LV.recMime;
  if (keep) LV.recFinishing = true;
  rec.onstop = () => {
    if (!keep) return;
    LV.recFinishing = false;
    if (!chunks.length) { LV.recErr = '녹화된 영상이 비어 있어요'; return; }
    LV.clip = clipFile(new Blob(chunks, { type: (mime || 'video/webm').split(';')[0] }));
    $('liveSave').textContent = canShareFile(LV.clip) ? '영상 공유하기' : '영상 저장하기';
  };
  try { if (rec.state !== 'inactive') rec.stop(); else rec.onstop(); } catch { rec.onstop(); }
}
$('liveSave').addEventListener('click', () => {
  if (LV.clip) { shareClip(LV.clip); return; }
  if (LV.rec || LV.recFinishing) toast('공이 떨어질 때까지 녹화하고 있어요. 잠시 뒤 다시 눌러 주세요.');
  else toast(`영상을 저장할 수 없어요: ${LV.recErr || '녹화가 시작되지 않았어요'}`, 5000);
});
$('liveGo').addEventListener('click', () => {
  if (!LV.est) return;
  const shot = saveShot(LV.est, LV.aim);
  if (!shot) return;
  closeLive();
  S.cur = shot; show('find');
});
$('liveNext').addEventListener('click', () => {
  LV.tracer = null; LV.est = null;
  stopRec(false);
  // the next ball usually sits in the same spot: try it first
  if (!(LV.hint && liveArm(LV.hint[0], LV.hint[1]))) setLiveState('aim');
});
$('liveClose').addEventListener('click', closeLive);
$('btnLive').addEventListener('click', openLive);

// camera settings are kept between visits
for (const id of ['vidFov', 'vidPitch', 'vidFps']) {
  const v = store.get('bf.' + id, null);
  if (v != null) $(id).value = v;
  $(id).addEventListener('change', () => store.set('bf.' + id, $(id).value));
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

show('home');
}
