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

let toastT;
function toast(msg, ms = 2800) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
function pill(id, text, cls) { const p = $(id); p.textContent = text; p.className = 'pill' + (cls ? ' ' + cls : ''); }

// ---------- model data ----------
const CLUBS_DEFAULT = [
  { id: 'D', name: '드라이버', carry: 200 }, { id: '3W', name: '3번 우드', carry: 180 },
  { id: '5W', name: '5번 우드', carry: 170 }, { id: 'UT', name: '유틸리티', carry: 160 },
  { id: '5i', name: '5번 아이언', carry: 150 }, { id: '6i', name: '6번 아이언', carry: 140 },
  { id: '7i', name: '7번 아이언', carry: 130 }, { id: '8i', name: '8번 아이언', carry: 120 },
  { id: '9i', name: '9번 아이언', carry: 110 }, { id: 'PW', name: '피칭', carry: 100 },
  { id: 'SW', name: '샌드', carry: 75 },
];
// f: distance factor, s: relative distance spread (1 sigma)
const CONTACT = [
  { id: 'good', label: '잘 맞음', f: 1, s: 0.07 },
  { id: 'ok', label: '조금 빗맞음', f: 0.85, s: 0.12 },
  { id: 'bad', label: '많이 빗맞음', f: 0.65, s: 0.2 },
];
// deg: how much further the ball keeps curving after it was last seen
const CURVE = [
  { id: 'hook', label: '훅', deg: -8 }, { id: 'draw', label: '드로우', deg: -3 },
  { id: 'straight', label: '똑바로', deg: 0 },
  { id: 'fade', label: '페이드', deg: 3 }, { id: 'slice', label: '슬라이스', deg: 8 },
];
// roll after landing, distance factor, spread multiplier
const LIE = [
  { id: 'fair', label: '페어웨이·러프', roll: 0.08, f: 1, sm: 1, sc: 1 },
  { id: 'trees', label: '숲·나무', roll: 0, f: 0.93, sm: 1.3, sc: 1.1 },
  { id: 'water', label: '해저드·물', roll: 0, f: 1, sm: 1, sc: 1 },
  { id: 'unknown', label: '모르겠음', roll: 0.04, f: 0.97, sm: 1.2, sc: 1.05 },
];
const COMPASS_ERR = 3; // degrees, typical phone compass error after calibration

// ---------- state ----------
const S = {
  clubs: store.get('bf.clubs', CLUBS_DEFAULT),
  shots: store.get('bf.shots', []),
  last: store.get('bf.last', { club: 'D', contact: 'good', curve: 'straight', lie: 'unknown' }),
  pos: null, heading: null, hMode: null, cur: null, view: 'home', pick: null,
};
function save() {
  if (S.shots.length > 200) S.shots = S.shots.slice(-200);
  store.set('bf.shots', S.shots); store.set('bf.clubs', S.clubs); store.set('bf.last', S.last);
}

// ---------- prediction ----------
// Learns from shots that were found: per-club distance ratio and an overall left/right bias.
function calib(clubId) {
  const done = S.shots.filter(s => s.found && s.raw);
  const r = done.filter(s => s.club === clubId).map(s => distBrg(s.tee, s.found).d / s.raw.dist);
  let ratio = 1;
  if (r.length) {
    const m = r.reduce((a, b) => a + b, 0) / r.length;
    ratio = 1 + (Math.min(1.4, Math.max(0.6, m)) - 1) * r.length / (r.length + 2);
  }
  const l = done.map(s => norm180(distBrg(s.tee, s.found).b - s.raw.angle));
  let lat = 0;
  if (l.length) {
    const m = l.reduce((a, b) => a + b, 0) / l.length;
    lat = Math.max(-15, Math.min(15, m)) * l.length / (l.length + 2);
  }
  return { ratio, lat, n: r.length, nAll: l.length };
}

function predict(s) {
  const club = S.clubs.find(c => c.id === s.club) || S.clubs[0];
  const ct = CONTACT.find(x => x.id === s.contact) || CONTACT[0];
  const cv = CURVE.find(x => x.id === s.curve) || CURVE[2];
  const li = LIE.find(x => x.id === s.lie) || LIE[3];
  const cal = calib(club.id);
  const rawDist = club.carry * ct.f * li.f * (1 + li.roll);
  const rawAngle = norm360(s.bearing + cv.deg * 0.5);
  const dist = Math.max(5, rawDist * cal.ratio + (s.adjD || 0));
  const angle = norm360(rawAngle + cal.lat + (s.adjA || 0));
  const sA = dist * (ct.s + 0.04) * li.sm + 3;
  const sC = dist * Math.tan(toRad(COMPASS_ERR + Math.abs(cv.deg) * 0.25)) * li.sc + Math.min(s.tee.acc || 5, 30) * 0.5 + 3;
  return { rawDist, rawAngle, dist, angle, sA, sC, center: offset(s.tee, angle, dist) };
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
  const s = S.cur;
  on(lay.tee, !!s);
  if (s) lay.tee.setLatLng(s.tee);
  const has = !!(s && s.bearing != null);
  for (const k of ['line', 'e2', 'e1', 'flag']) on(lay[k], has);
  if (!has) return null;
  const p = predict(s);
  lay.line.setLatLngs([s.tee, p.center]);
  const outer = ellipse(p, 2);
  lay.e2.setLatLngs(outer); lay.e1.setLatLngs(ellipse(p, 1)); lay.flag.setLatLng(p.center);
  if (fit) map.fitBounds(L.latLngBounds([s.tee, ...outer]), { padding: [24, 24], maxZoom: 19 });
  return p;
}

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
  const ll = { lat: e.latlng.lat, lng: e.latlng.lng };
  if (S.pick === 'bearing' && S.cur) {
    S.pick = null;
    setBearing(distBrg(S.cur.tee, ll).b);
    toast('지도에서 고른 방향을 저장했어요');
    return;
  }
  if (!S.pos || S.pos.manual) {
    S.pos = { ...ll, acc: 5, manual: true };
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
  if (firstFix) { firstFix = false; if (!S.cur) map.setView(p, 18); }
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

// ---------- compass ----------
let sx = 0, sy = 0, oriQueued = false;
function onOri(e, abs) {
  let h;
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
  if (!$('aim').hidden) {
    $('aimHead').textContent = `${Math.round(S.heading)}° ${dirName(S.heading)}`;
    $('aimSave').disabled = false;
  }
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
  S.view = v;
  for (const [id, name] of [['vHome', 'home'], ['vShot', 'shot'], ['vFind', 'find'], ['vSet', 'set']]) $(id).hidden = name !== v;
  $('sheet').scrollTop = 0;
  if (v === 'home') { S.cur = null; renderHist(); }
  if (v === 'shot') renderShot();
  if (v === 'set') renderSet();
  if (v === 'find') {
    updateFind();
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then(w => { wake = w; }).catch(() => {});
  } else if (wake) { wake.release().catch(() => {}); wake = null; }
  draw(v === 'find' || v === 'shot');
}
function refresh() { const p = draw(false); if (S.view === 'shot') shotInfo(p); if (S.view === 'find') updateFind(); }

// --- home ---
function fmtTime(t) { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; }
function renderHist() {
  const list = S.shots.filter(s => s.bearing != null).slice(-8).reverse();
  $('hist').innerHTML = list.length ? list.map(s => {
    const club = S.clubs.find(c => c.id === s.club);
    let st = '찾는 중';
    if (s.found) st = `찾음 · 예측과 ${s.err ?? Math.round(distBrg(predict(s).center, s.found).d)}m 차이`;
    else if (s.lost) st = '못 찾음';
    return `<li><div>${fmtTime(s.t)} · ${club ? club.name : s.club}<small>${st}</small></div><button data-id="${s.id}">보기</button></li>`;
  }).join('') : '<li><div><small>아직 기록이 없어요.</small></div></li>';
}
$('hist').addEventListener('click', e => {
  const b = e.target.closest('button[data-id]'); if (!b) return;
  const s = S.shots.find(x => x.id === b.dataset.id); if (!s) return;
  show('home'); S.cur = s; show('find');
});
$('btnStart').addEventListener('click', () => {
  askOri();
  if (!S.pos) { toast('아직 위치를 못 잡았어요. 잠시 기다리거나 지도에서 내 위치를 눌러 주세요.'); return; }
  S.cur = { id: Date.now().toString(36), t: Date.now(), tee: { lat: S.pos.lat, lng: S.pos.lng, acc: S.pos.acc },
    ...S.last, bearing: null, adjA: 0, adjD: 0 };
  show('shot');
});

// --- shot ---
function segHTML(items, sel, sub) {
  return items.map(x => `<button data-v="${x.id}" class="${x.id === sel ? 'on' : ''}">${sub ? `${x.id}<small>${x.carry}m</small>` : x.label}</button>`).join('');
}
function renderShot() {
  const s = S.cur;
  $('clubs').innerHTML = segHTML(S.clubs, s.club, true);
  $('contact').innerHTML = segHTML(CONTACT, s.contact);
  $('curve').innerHTML = segHTML(CURVE, s.curve);
  $('lie').innerHTML = segHTML(LIE, s.lie);
  const onBtn = $('clubs').querySelector('.on'); if (onBtn) onBtn.scrollIntoView({ block: 'nearest', inline: 'center' });
  shotInfo(s.bearing != null ? predict(s) : null);
}
function shotInfo(p) {
  $('btnGo').disabled = !p;
  $('btnAim').textContent = p ? '방향 다시 겨누기' : '공이 사라진 방향 겨누기';
  $('aimInfo').textContent = p
    ? `방향 ${Math.round(S.cur.bearing)}°(${dirName(S.cur.bearing)}) 저장 · 예상 거리 약 ${Math.round(p.dist)}m · 핵심 구역 약 ${Math.round(p.sC * 2)}×${Math.round(p.sA * 2)}m`
    : '카메라 십자선을 공이 마지막으로 보인 곳에 맞추면 돼요.';
}
for (const [id, key] of [['clubs', 'club'], ['contact', 'contact'], ['curve', 'curve'], ['lie', 'lie']]) {
  $(id).addEventListener('click', e => {
    const b = e.target.closest('button[data-v]'); if (!b || !S.cur) return;
    S.cur[key] = b.dataset.v; S.last[key] = b.dataset.v;
    for (const x of $(id).children) x.classList.toggle('on', x === b);
    save(); refresh();
  });
}
function setBearing(b) {
  S.cur.bearing = norm360(b); S.cur.adjA = 0; S.cur.adjD = 0;
  if (!S.shots.includes(S.cur)) S.shots.push(S.cur);
  save(); draw(true); shotInfo(predict(S.cur));
}
$('btnCancel').addEventListener('click', () => show('home'));
$('btnGo').addEventListener('click', () => show('find'));

// --- aim (camera + compass) ---
let cam = null;
async function openAim() {
  askOri();
  $('aim').hidden = false;
  $('aimSave').disabled = S.heading == null;
  $('aimHead').textContent = S.heading == null ? '나침반 대기' : `${Math.round(S.heading)}° ${dirName(S.heading)}`;
  $('aimHint').textContent = '공이 마지막으로 보인 곳에 십자선을 맞추세요';
  try {
    cam = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    $('cam').srcObject = cam;
  } catch {
    $('aimHint').textContent = '카메라를 쓸 수 없어요. 핸드폰 뒷면을 공이 사라진 쪽으로 세워서 겨누세요.';
  }
}
function closeAim() {
  $('aim').hidden = true;
  if (cam) { cam.getTracks().forEach(t => t.stop()); cam = null; }
  $('cam').srcObject = null;
}
$('btnAim').addEventListener('click', openAim);
$('aimCancel').addEventListener('click', closeAim);
$('aimSave').addEventListener('click', () => {
  if (S.heading == null) return;
  if (S.hMode !== 'cam') toast('핸드폰을 세워서 카메라로 겨누면 더 정확해요', 3500);
  const h = S.heading; closeAim(); setBearing(h);
});
$('aimMap').addEventListener('click', () => {
  closeAim(); S.pick = 'bearing';
  toast('지도에서 공이 사라진 쪽을 눌러 주세요', 4000);
});

// --- find ---
let target = null;
function updateFind() {
  const s = S.cur; if (!s || s.bearing == null) return;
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
  s.raw = { dist: p.rawDist, angle: p.rawAngle };
  s.err = Math.round(distBrg(p.center, s.found).d);
  save();
  toast(`예측과 ${s.err}m 차이났어요. 다음 예측에 반영할게요.`, 4000);
  show('home');
});
$('btnLost').addEventListener('click', () => { if (S.cur) { S.cur.lost = true; save(); } show('home'); });
$('btnEdit').addEventListener('click', () => { const s = S.cur; show('shot'); S.cur = s; renderShot(); draw(true); });
$('btnHome').addEventListener('click', () => show('home'));

// --- settings ---
function renderSet() {
  $('clubTable').innerHTML = S.clubs.map((c, i) => {
    const cal = calib(c.id);
    const note = cal.n ? `보정 ${cal.ratio >= 1 ? '+' : ''}${Math.round((cal.ratio - 1) * 100)}% (${cal.n}회)` : '';
    return `<tr><td>${c.name}</td><td><input id="carry-${c.id}" type="number" inputmode="numeric" min="10" max="350" value="${c.carry}" data-i="${i}"> m</td><td><small>${note}</small></td></tr>`;
  }).join('');
  const lat = calib('').lat, n = calib('').nAll;
  $('calInfo').textContent = n ? `찾은 공 ${n}개로 좌우 ${Math.abs(lat).toFixed(1)}° ${lat >= 0 ? '오른쪽' : '왼쪽'} 보정 중이에요.` : '아직 찾은 공 기록이 없어 자동 보정 전이에요.';
}
$('clubTable').addEventListener('change', e => {
  const i = Number(e.target.dataset.i), v = Number(e.target.value);
  if (S.clubs[i] && v >= 10 && v <= 350) { S.clubs[i].carry = Math.round(v); save(); }
});
$('btnSet').addEventListener('click', () => show(S.view === 'set' ? 'home' : 'set'));
$('btnSetClose').addEventListener('click', () => show('home'));
$('btnReset').addEventListener('click', () => {
  if (!confirm('샷 기록과 자동 보정을 모두 지울까요? 되돌릴 수 없어요.')) return;
  S.shots = []; save(); renderSet(); toast('기록을 지웠어요');
});

// ---------- offline map tiles ----------
function tileXY(lat, lng, z) {
  const n = 2 ** z, r = toRad(lat);
  return { x: Math.floor((lng + 180) / 360 * n), y: Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n) };
}
$('btnCache').addEventListener('click', async () => {
  if (!navigator.serviceWorker || !navigator.serviceWorker.controller) { toast('이 브라우저에서는 지도 저장을 못 해요. 새로고침 후 다시 시도해 주세요.'); return; }
  const c = S.pos || map.getCenter(), R = 700, urls = [];
  for (let z = 15; z <= 19; z++) {
    const a = tileXY(c.lat + R / M, c.lng - R / (M * Math.cos(toRad(c.lat))), z);
    const b = tileXY(c.lat - R / M, c.lng + R / (M * Math.cos(toRad(c.lat))), z);
    for (let x = a.x; x <= b.x; x++) for (let y = a.y; y <= b.y; y++)
      urls.push(`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`);
  }
  const btn = $('btnCache'); btn.disabled = true;
  let done = 0, fail = 0;
  const work = async () => {
    while (urls.length) {
      const u = urls.pop();
      try { const r = await fetch(u, { mode: 'cors' }); if (!r.ok) fail++; } catch { fail++; }
      done++;
      if (done % 20 === 0) btn.textContent = `지도 저장 중… ${done}장`;
    }
  };
  const total = urls.length;
  await Promise.all(Array.from({ length: 6 }, work));
  btn.disabled = false; btn.textContent = '이 근처 위성 지도 저장 (전파 약한 곳 대비)';
  toast(fail ? `${total - fail}/${total}장 저장했어요` : `반경 ${R}m 지도 ${total}장을 저장했어요`, 4000);
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

show('home');
}
