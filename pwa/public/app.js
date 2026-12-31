// 마인약품 요율표 PWA
// 1) 접속: 개인 코드 + 이 기기의 무작위 ID로 /api/activate → 토큰을 받아 보관 (기기 1대 고정은 서버가 판단)
// 2) 데이터: 토큰으로 /api/data를 받아 기기 안 캐시에 보관 → 다음부터는 캐시로 바로 띄우고 뒤에서 새 버전 확인
// 3) 화면: 검색(+생산형태 필터)·이달 변동·즐겨찾기 탭 + 상단 배너(banner.json)

const PAGE = 50;
const $ = (id) => document.getElementById(id);
const norm = (s) => String(s).toLowerCase().replace(/\s+/g, "");
// 초성 검색: 'ㅇㅌㄹㅂㅅㅌㅌㄴ' → 아토르바스타틴. 한글 글자를 첫 자음으로 바꾼 글자열과 비교한다.
const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const toCho = (s) => s.replace(/[가-힣]/g, (c) => CHO[Math.floor((c.charCodeAt(0) - 0xAC00) / 588)]);
const isCho = (t) => /^[ㄱ-ㅎ]+$/.test(t);
const KO = new Intl.Collator("ko");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
// 숫자가 아닌 약가(예: "비급여")가 오면 NaN원 대신 적힌 그대로 보여준다
// 카드·공유 글에서 약가 0(엑셀에 0으로 적힌 약 2천 행, 대개 급여 삭제·판매중단)은 "0원" 대신 비워 둔다(2026-12-24)
const hasPrice = (v) => v !== "" && v != null && v !== 0;
const won = (v) => (v === "" || v == null ? "" : Number.isFinite(Number(v)) ? Number(v).toLocaleString("ko-KR") + "원" : String(v));

const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
};

// 고객용 화면: 원장님께 폰을 보여줄 때 요율(코드)을 가린다. 켜 두면 앱을 다시 열어도 유지(켜졌다는 표시가 항상 보임).
let cust = store.get("mr-cust") === "1";

// 화면 아래 잠깐 뜨는 안내
let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

// ── 기기·접속 상태 ────────────────────────────────────────────────
// 저장이 안 되는 브라우저(개인정보 보호 모드 등)면 null - 그대로 등록하면 서버엔 이 기기로 묶이는데
// 기기 ID가 남지 않아 다음에 "다른 기기"로 잠기므로 등록 자체를 막는다
function deviceId() {
  let id = store.get("mr-device");
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""));
    store.set("mr-device", id);
    if (store.get("mr-device") !== id) return null;
  }
  return id;
}

const ua = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isKakao = /KAKAOTALK/i.test(ua);
const isInApp = isKakao || /NAVER\(inapp|Instagram|FBAN|FBAV|Line\//i.test(ua);

function showGate(message) {
  $("app").hidden = true;
  $("gate").hidden = false;
  $("gate-code").hidden = $("gate-ios").hidden = $("gate-inapp").hidden = true;
  if (isInApp) {
    $("gate-inapp").hidden = false;
    $("open-external").href = isKakao
      ? "kakaotalk://web/openExternal?url=" + encodeURIComponent(location.href)
      : location.href;
  } else if (isIOS && !isStandalone) {
    // 아이폰은 사파리와 홈 화면 앱의 저장공간이 달라서, 사파리에서 코드를 넣으면 홈 화면 앱이 다른 기기가 된다
    $("gate-ios").hidden = false;
  } else {
    $("gate-code").hidden = false;
    $("code-msg").textContent = message || "";
    setTimeout(() => $("code").focus(), 50);
  }
}

$("code-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = $("code").value.trim();
  if (!code) { $("code-msg").textContent = "코드를 입력해 주세요."; return; }
  const device = deviceId();
  if (!device) {
    $("code-msg").textContent = "이 브라우저는 정보를 저장할 수 없어요(개인정보 보호 모드 등). 일반 모드로 열거나 홈 화면 앱에서 입력해 주세요.";
    return;
  }
  $("code-submit").disabled = true;
  $("code-msg").textContent = "";
  try {
    const res = await fetch("/api/activate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, device }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.token) {
      $("code-msg").textContent = body.message || "코드를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.";
      return;
    }
    store.set("mr-token", body.token);
    store.set("mr-lastok", String(Date.now()));
    startApp();
  } catch (err) {
    $("code-msg").textContent = "인터넷 연결을 확인한 뒤 다시 시도해 주세요.";
  } finally {
    $("code-submit").disabled = false;
  }
});

// ── 데이터 (기기 안 캐시 + 새 버전 확인) ──────────────────────────────
const DATA_CACHE = "mine-rate-data";
const DATA_KEY = "/__data__";

async function cachedData() {
  try {
    const c = await caches.open(DATA_CACHE);
    const res = await c.match(DATA_KEY);
    if (!res) return null;
    return { etag: res.headers.get("x-etag") || "", data: await res.json() };
  } catch (e) { return null; }
}

async function saveData(text, etag) {
  try {
    const c = await caches.open(DATA_CACHE);
    await c.put(DATA_KEY, new Response(text, { headers: { "content-type": "application/json", "x-etag": etag } }));
  } catch (e) {}
}

async function clearData() {
  try { await caches.delete(DATA_CACHE); } catch (e) {}
}

function notice(msg) {
  $("notice").textContent = msg || "";
  $("notice").hidden = !msg;
}

// 서버에서 코드가 유효하다고 마지막으로 확인된 시각(mr-lastok). 인터넷이 끊긴 채로 이 기간이 지나면 저장된 요율표를 열어 주지 않는다
// (사용을 중지당한 사람이 비행기 모드로 계속 보는 것을 막기 위해, 2026-12-10)
const OFFLINE_DAYS = 7;
const markOk = () => store.set("mr-lastok", String(Date.now()));

async function startApp() {
  const token = store.get("mr-token");
  if (!token) { showGate(); return; }
  $("gate").hidden = true;
  $("app").hidden = false;
  loadBanner();

  const cached = await cachedData();
  let lastOk = +store.get("mr-lastok") || 0;
  if (!lastOk) { markOk(); lastOk = Date.now(); } // 이 기능이 생기기 전부터 쓰던 폰은 오늘부터 센다
  const stale = Date.now() - lastOk > OFFLINE_DAYS * 864e5;
  if (cached && !stale) setData(cached.data);

  try {
    const res = await fetch("/api/data", {
      headers: { authorization: "Bearer " + token, ...(cached && cached.etag ? { "if-none-match": cached.etag } : {}) },
      cache: "no-store",
    });
    if (res.status === 304) { markOk(); if (cached && stale) setData(cached.data); notice(""); loadSupply(); return; }
    if (res.status === 401) {
      const body = await res.json().catch(() => ({}));
      store.del("mr-token");
      await clearData();
      showGate(body.message || "코드를 다시 입력해 주세요.");
      return;
    }
    if (!res.ok) throw new Error("HTTP " + res.status);
    markOk();
    const text = await res.text();
    await saveData(text, res.headers.get("etag") || "");
    setData(JSON.parse(text));
    notice("");
    loadSupply();
  } catch (err) {
    if (cached && stale) { $("meta").innerHTML = ""; $("list").innerHTML = `<p class="empty">${OFFLINE_DAYS}일 넘게 인터넷에 연결되지 않아<br>요율표를 열 수 없어요.<br>인터넷에 연결한 뒤 앱을 다시 열어 주세요.</p>`; }
    else if (cached) notice("인터넷에 연결되지 않아 마지막으로 받은 요율표를 보여드려요.");
    else $("list").innerHTML = `<p class="empty">요율표를 받지 못했습니다.<br>인터넷 연결을 확인한 뒤 앱을 다시 열어 주세요.</p>`;
  }
}

// ── 상단 배너 (banner.json: {items: [{image, url, start?, end?}]}) ──────────
let bannerTimer;
async function loadBanner() {
  let items = [];
  try {
    const res = await fetch("/banner.json", { cache: "no-store" });
    // 시작·종료일은 이 폰의 날짜(한국 시간) 기준. toISOString()은 UTC라 새벽 0~9시에 하루가 어긋난다
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    items = ((await res.json()).items || []).filter((b) => {
      return b.image && (!b.start || b.start <= today) && (!b.end || today <= b.end);
    });
  } catch (e) {}
  const box = $("banner");
  clearInterval(bannerTimer);
  if (!items.length) { box.hidden = true; return; }
  let i = 0;
  const show = () => {
    const b = items[i];
    const img = `<img src="${esc(b.image)}" alt="${esc(b.alt || "")}">`;
    box.innerHTML = (b.url ? `<a href="${esc(b.url)}" target="_blank" rel="noopener">${img}</a>` : `<a>${img}</a>`) +
      (items.length > 1 ? `<span class="dots">${items.map((_, k) => `<i class="${k === i ? "on" : ""}"></i>`).join("")}</span>` : "");
  };
  show();
  box.hidden = false;
  if (items.length > 1) bannerTimer = setInterval(() => { i = (i + 1) % items.length; show(); }, 5000);
}

// ── 앱 설치 안내 (안드로이드 크롬 등에서 브라우저로 열었을 때) ─────────────
let installEvent;
addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installEvent = e;
  if (!isStandalone && store.get("mr-install-closed") !== "1") $("install").hidden = false;
});
$("install-btn").addEventListener("click", async () => {
  if (!installEvent) return;
  installEvent.prompt();
  await installEvent.userChoice.catch(() => null);
  installEvent = null;
  $("install").hidden = true;
});
$("install-close").addEventListener("click", () => { $("install").hidden = true; store.set("mr-install-closed", "1"); });

// ── 검색 화면 ───────────────────────
// 행 구조: [성분명, 코드, 제약사명, 제조형태, 품목명, 약가, 오리지널(대조의약품), 보험코드, 포장, 용법용량 번호, 효능효과 번호,
//          약효군 번호, 생동, 식약처 품목번호, 같은 성분·함량 묶음 대표 품목번호] (13·14번은 2026-12-30, 공급부족 탭 연결용)
// 번호는 DATA.uses(같은 문구는 한 번만 담은 목록)의 위치, -1이면 없음 (build.py가 Druginform DB에서 채움)
const textAt = (k) => (typeof k === "number" && k >= 0 && DATA.uses ? DATA.uses[k] || "" : "");
// 효능효과·용법용량: 접힌 상태는 2줄 미리보기, 제목을 누르면 전체
const foldBox = (label, text) => (text
  ? `<details class="dose"><summary><span class="dose-label">${label}</span><span class="dose-prev">${esc(text)}</span></summary><div class="dose-full">${esc(text)}</div></details>`
  : "");
let DATA = null, rows = [], coNorm = [], hay = [], cho = [], KEYS = new WeakMap(), BYKEY = new Map(), SEQROWS = new Map(), REPROWS = new Map();

function setData(d) {
  DATA = d;
  rows = d.rows || [];
  coNorm = rows.map((r) => norm(r[2]));
  hay = rows.map((r) => norm([r[0], r[2], r[4], r[6], r[7]].join("|")));
  cho = hay.map(toCho);
  // 행마다 겹치지 않는 열쇠(보험코드|제약사|품목명, 완전히 같은 행은 #2…) - 같은 보험코드를 여러 제약사가 쓰는 품목이 있어서
  KEYS = new WeakMap(); BYKEY = new Map();
  const seen = {};
  for (const r of rows) {
    const base = `${r[7]}|${r[2]}|${r[4]}`;
    const n = (seen[base] = (seen[base] || 0) + 1);
    const k = n === 1 ? base : `${base}#${n}`;
    KEYS.set(r, k); BYKEY.set(k, r);
  }
  migrateFavs();
  // 약효군 고르기 목록(가나다순, 품목 수 표시)
  const counts = {};
  rows.forEach((r) => { if (r[11] >= 0) counts[r[11]] = (counts[r[11]] || 0) + 1; });
  const list = (d.groups || []).map((g, i) => [g, counts[i] || 0]).sort((a, b) => KO.compare(a[0], b[0]));
  $("grp").innerHTML = `<option value="">약효군 전체</option>` + list.map(([g, n]) => `<option value="${esc(g)}">${esc(g)} (${n})</option>`).join("");
  if (state.grp && !(d.groups || []).includes(state.grp)) state.grp = "";
  if (state.orig && !rows.some((r) => r[6] === state.orig)) state.orig = "";
  SEQROWS = new Map(); REPROWS = new Map();
  rows.forEach((r, i) => {
    if (r[13]) { if (!SEQROWS.has(r[13])) SEQROWS.set(r[13], []); SEQROWS.get(r[13]).push(i); }
    if (r[14]) { if (!REPROWS.has(r[14])) REPROWS.set(r[14], []); REPROWS.get(r[14]).push(i); }
  });
  if (state.rep && !REPROWS.has(state.rep)) { state.rep = ""; state.repName = ""; }
  $("grp").value = state.grp;
  $("src").textContent = d.source || "";
  render();
  checkSupNew();
  cmpUpdate();
}

// extra: 추가조건 [{op: "and"|"or", q}] - 검색어 칸 아래에 최대 MAX_EXTRA줄
const MAX_EXTRA = 3;
// ing: 성분 칩을 눌렀을 때의 정확한 성분명 - 값이 있으면 맨 위 검색란은 A열이 이 값과 똑같은 행만 찾는다
let state = { tab: "search", q: "", co: "", sort: "rate", mfg: "all", extra: [], ing: "", grp: "", orig: "", rep: "", repName: "", supQ: "", supAll: false, shown: PAGE };
try { Object.assign(state, JSON.parse(store.get("rate-ui") || "{}"), { shown: PAGE }); } catch (e) {}
if (!Array.isArray(state.extra)) state.extra = [];
if (state.sort !== "rate" && state.sort !== "price") state.sort = "rate"; // 예전의 "기본순"(base)은 2026-12에 없앰 → 코드순
state.extra = state.extra.filter((x) => x && (x.op === "and" || x.op === "or")).slice(0, MAX_EXTRA)
  .map((x) => ({ op: x.op, q: String(x.q ?? "") }));
if (state.ing !== state.q) state.ing = "";
if (typeof state.grp !== "string") state.grp = "";
if (typeof state.orig !== "string") state.orig = "";
if (typeof state.rep !== "string" || typeof state.repName !== "string") { state.rep = ""; state.repName = ""; }
state.supQ = ""; // 공급부족 탭 거르기 글자는 앱을 다시 열면 비움(배지로 들어온 묶음 이름이 남아 목록이 1개만 보이던 문제, 2026-12-31)
state.supAll = state.supAll === true;
if (state.tab !== "fav") state.tab = "search"; // 예전의 'O월 변동' 탭은 2026-11에 없앰
const save = () => store.set("rate-ui", JSON.stringify({ tab: state.tab, q: state.q, co: state.co, sort: state.sort, mfg: state.mfg, extra: state.extra, ing: state.ing, grp: state.grp, orig: state.orig, rep: state.rep, repName: state.repName, supAll: state.supAll }));

// 즐겨찾기: 이 폰에만 저장. 보험코드로 기억해서 2달마다 데이터가 바뀌어도 그대로 남는다
// (보험코드는 행마다 유일 - 앞에 D가 붙은 다른 유통채널 행도 따로 구분됨). 최근에 추가한 것이 앞.
const favKey = (r) => KEYS.get(r) || "e:" + r[7];
let favs = [];
try { favs = JSON.parse(store.get("mr-favs") || "[]"); } catch (e) {}
const isFav = (k) => favs.includes(k);
// 2026-12-10 전에는 열쇠가 보험코드뿐("e:보험코드")이라 같은 보험코드의 다른 제약사 행까지 함께 켜졌다. 예전 열쇠는 그때 즐겨찾기 탭에 보이던
// 행(같은 코드 중 마지막 행)의 새 열쇠로 바꿔 둔다.
function migrateFavs() {
  const old = (k) => /^e:[^|]*$/.test(k) || k.startsWith("n:");
  if (!favs.some(old)) return;
  const lastByEdi = new Map(), byCoName = new Map();
  for (const r of rows) { lastByEdi.set(r[7], r); byCoName.set(r[2] + "|" + r[4], r); }
  const out = [];
  for (const k of favs) {
    const r = /^e:[^|]*$/.test(k) ? lastByEdi.get(k.slice(2)) : k.startsWith("n:") ? byCoName.get(k.slice(2)) : null;
    const nk = r ? KEYS.get(r) : k;
    if (!out.includes(nk)) out.push(nk);
  }
  favs = out;
  store.set("mr-favs", JSON.stringify(favs));
}
function toggleFav(k) {
  favs = isFav(k) ? favs.filter((x) => x !== k) : [k, ...favs];
  store.set("mr-favs", JSON.stringify(favs));
}

const mfgKind = (mfg) => (!mfg ? "unknown" : String(mfg).startsWith("위탁") ? "consigned" : "self");

function card(r, note) {
  const [ing, rate, co, mfg, name, price, orig, ins, pack, useIdx, effIdx, grpIdx, bio] = r;
  const mfgCls = mfgKind(mfg);
  const gname = grpIdx >= 0 && DATA.groups ? DATA.groups[grpIdx] || "" : "";
  const k = favKey(r), on = isFav(k);
  return `<article class="card">
    <div class="body">
      <div class="namerow"><span class="name">${esc(name)}</span><button type="button" class="share" data-share="${esc(k)}" aria-label="제품 정보 공유(요율 제외)">공유</button><button type="button" class="fav" data-fav="${esc(k)}" aria-pressed="${on}" aria-label="즐겨찾기">${on ? "★" : "☆"}</button></div>
      <div class="co">${esc(co)}${hasPrice(price) ? ` · <span class="price">${won(price)}</span>` : ""}</div>
      <div class="chips">
        ${ing ? `<button class="ing" data-q="${esc(ing)}">${esc(ing)}</button>` : ""}
        <span class="mfg ${mfgCls}">${mfg ? esc(mfg) : "제조형태 확인불가"}</span>
        ${bio ? `<span class="bio">${esc(bio)}</span>` : ""}
        ${supBadge(r)}
        ${gname ? `<button type="button" class="grpchip" data-g="${esc(gname)}">${esc(gname)}</button>` : ""}
      </div>
      ${orig ? `<div class="line">오리지널: <button type="button" class="origbtn" data-o="${esc(orig)}" aria-label="${esc(orig)}의 대체 제품 모아 보기">${esc(orig)}</button></div>` : ""}
      ${ins ? `<div class="line">보험 ${esc(ins)}</div>` : ""}
      ${note ? `<div class="diffnote">${note}</div>` : ""}
      ${foldBox("효능효과", textAt(effIdx))}
      ${foldBox("용법용량", textAt(useIdx))}
      ${pack ? `<div class="chips"><span class="tag">포장 ${esc(String(pack).replace(/\s*,\s*/g, ", "))}</span></div>` : ""}
      <div class="acts"><button type="button" class="cmp" data-cmp="${esc(k)}" aria-pressed="${cmp.includes(k)}" aria-label="비교에 담기">${cmp.includes(k) ? "✓ 비교 담음" : "＋ 비교 담기"}</button></div>
    </div>
    <div class="rate"><span class="l">코드</span><span class="n">${esc(rate)}</span></div>
  </article>`;
}

// 검색어 조건들: 맨 위 검색란 + 추가조건 줄. 빈 칸은 빼고, 위에서부터 차례로 그리고(AND)/또는(OR)로 합친다.
// 예) A 그리고 B 또는 C → (A 그리고 B) 또는 C. 한 칸 안의 띄어쓴 단어들은 지금처럼 모두 들어 있어야 맞음.
function conditions() {
  const toTerms = (q) => String(q || "").trim().split(/\s+/).map(norm).filter(Boolean);
  return [{ op: "and", terms: toTerms(state.q), exact: state.ing }, ...state.extra.map((x) => ({ op: x.op, terms: toTerms(x.q) }))]
    .filter((c) => c.terms.length);
}

function filtered() {
  const conds = conditions();
  const co = norm(state.co);
  const mfg = state.mfg;
  const gi = state.grp ? (DATA.groups || []).indexOf(state.grp) : -1;
  const idx = [];
  for (let i = 0; i < rows.length; i++) {
    if ((co && !coNorm[i].includes(co)) || (mfg !== "all" && mfgKind(rows[i][3]) !== mfg) || (state.grp && rows[i][11] !== gi) || (state.orig && rows[i][6] !== state.orig) || (state.rep && rows[i][14] !== state.rep)) continue;
    let ok = true;
    conds.forEach((c, k) => {
      const hit = c.exact ? rows[i][0] === c.exact : c.terms.every((t) => (isCho(t) ? cho[i] : hay[i]).includes(t));
      ok = k === 0 ? hit : c.op === "or" ? ok || hit : ok && hit;
    });
    if (ok) idx.push(i);
  }
  const num = (v) => (typeof v === "number" ? v : -1);
  // 고객용 화면에서는 요율 순서가 드러나지 않게 품목명 가나다순
  const sort = cust ? "name" : state.sort;
  if (sort === "rate") idx.sort((a, b) => num(rows[b][1]) - num(rows[a][1]));
  if (sort === "price") idx.sort((a, b) => num(rows[b][5]) - num(rows[a][5]));
  if (sort === "name") idx.sort((a, b) => KO.compare(String(rows[a][4]), String(rows[b][4])));
  return idx;
}

function renderSearch() {
  const idx = filtered();
  const conds = conditions();
  const filtering = conds.length || state.co || state.grp || state.orig || state.rep || state.mfg !== "all";
  $("meta").innerHTML = `<span><b>${idx.length.toLocaleString()}</b>건${filtering ? "" : ` (전체)`}</span>${state.ing ? `<button type="button" id="ing-off" class="ing-off">같은 성분만 · 복합제도 보기</button>` : ""}${state.orig ? `<button type="button" id="orig-off" class="ing-off orig-off">오리지널 ${esc(state.orig)} 대체 ×</button>` : ""}${state.rep ? `<button type="button" id="rep-off" class="ing-off orig-off">같은 성분·함량 ${esc(state.repName)} ×</button>` : ""}`;
  if (!idx.length) {
    const qText = [state.q.trim(), ...state.extra.filter((x) => x.q.trim()).map((x) => (x.op === "or" ? "또는 " : "그리고 ") + x.q.trim())]
      .filter(Boolean).join(" ");
    const what = [qText, state.orig ? "오리지널 " + state.orig : "", state.rep ? state.repName : "", state.co, state.grp, state.mfg === "self" ? "자체생산" : state.mfg === "consigned" ? "위탁생산" : ""].filter(Boolean).join(" · ");
    $("list").innerHTML = `<p class="empty">“${esc(what)}”에 맞는 품목이 없습니다.<br>띄어쓰기를 바꾸거나 조건을 줄여 보세요.</p>`;
    return;
  }
  const html = idx.slice(0, state.shown).map((i) => card(rows[i])).join("");
  const rest = idx.length - state.shown;
  $("list").innerHTML = html + (rest > 0 ? `<button class="more" id="more">${Math.min(rest, PAGE)}건 더 보기 (남은 ${rest.toLocaleString()}건)</button>` : "");
}

// 지난달 자료와 자동으로 비교한 결과(build.py가 만들어 data.diff에 넣음): 신규·요율 변동·약가 변동·빠진 품목
const DIFF_STEP = 30;
let diffShown = {};
function diffLists() {
  const d = DATA.diff, rate = (i) => (typeof rows[i][1] === "number" ? rows[i][1] : 0);
  const ok = (i) => rows[i];
  return {
    new: d.new.filter(ok).map((i) => [i, ""]).sort((a, b) => rate(b[0]) - rate(a[0])),
    up: d.up.filter(([i]) => ok(i)).map(([i, p]) => [i, `코드 <s>${esc(p)}</s> → <b class="up">${esc(rows[i][1])}</b>`, rate(i) - p]).sort((a, b) => b[2] - a[2]),
    down: d.down.filter(([i]) => ok(i)).map(([i, p]) => [i, `코드 <s>${esc(p)}</s> → <b class="down">${esc(rows[i][1])}</b>`, rate(i) - p]).sort((a, b) => a[2] - b[2]),
    price: d.price.filter(([i]) => ok(i)).map(([i, p]) => [i, `약가 <s>${esc(won(p))}</s> → <b>${esc(won(rows[i][5]))}</b>`]),
  };
}
function renderDiff() {
  const d = DATA.diff, L = diffLists();
  const secs = [["new", "새로 들어온 품목"], ["up", "요율이 오른 품목"], ["down", "요율이 내린 품목"], ["price", "약가가 바뀐 품목"]];
  const total = secs.reduce((n, [k]) => n + L[k].length, 0) + d.gone.length;
  $("meta").innerHTML = `<span><b>${total.toLocaleString()}</b>건 변동</span><span>${esc(d.label)} 대비</span>`;
  let out = "";
  for (const [k, title] of secs) {
    const items = L[k];
    if (!items.length) continue;
    const n = diffShown[k] || DIFF_STEP;
    out += `<h2>${title}<span>${items.length.toLocaleString()}건</span></h2>` + items.slice(0, n).map(([i, note]) => card(rows[i], note)).join("");
    if (items.length > n) out += `<button class="more" data-dmore="${k}">${Math.min(items.length - n, DIFF_STEP)}건 더 보기 (남은 ${(items.length - n).toLocaleString()}건)</button>`;
  }
  if (d.gone.length) {
    const n = diffShown.gone || DIFF_STEP;
    out += `<h2>이번 달 빠진 품목<span>${d.gone.length.toLocaleString()}건</span></h2>` + d.gone.slice(0, n).map(([name, co]) =>
      `<div class="gone-item"><span class="name">${esc(name)}</span><span class="co">${esc(co)}</span></div>`).join("");
    if (d.gone.length > n) out += `<button class="more" data-dmore="gone">${Math.min(d.gone.length - n, DIFF_STEP)}건 더 보기 (남은 ${(d.gone.length - n).toLocaleString()}건)</button>`;
  }
  $("list").innerHTML = out || `<p class="empty">지난달과 달라진 품목이 없어요.</p>`;
}

function renderFav() {
  const pos = new Map(rows.map((r, i) => [favKey(r), i]));
  const found = favs.filter((k) => pos.has(k));
  const missing = favs.length - found.length;
  $("meta").innerHTML = `<span><b>${found.length}</b>개 즐겨찾기</span>`;
  const note = missing
    ? `<div class="fav-missing"><span>즐겨찾기 ${missing}개는 이번 요율표에 없어요.</span><button type="button" id="fav-clean">정리</button></div>`
    : "";
  $("list").innerHTML = note + (found.length
    ? found.map((k) => card(rows[pos.get(k)])).join("")
    : `<p class="empty">아직 즐겨찾기가 없어요.<br>검색 결과에서 품목 이름 옆 ☆를 눌러 모아 보세요.</p>`);
}

function render() {
  if (!DATA) return;
  // 이달 변동 탭은 지난달 자료가 있을 때만, 고객용 화면에서는 숨김(요율이 나옴)
  $("tab-diff").hidden = !DATA.diff || cust;
  if (state.tab === "diff" && $("tab-diff").hidden) state.tab = "search";
  for (const t of ["search", "hist", "fav", "diff", "sup"]) $("tab-" + t).setAttribute("aria-selected", state.tab === t);
  $("searchrow").hidden = $("filters").hidden = $("extras-more").hidden = state.tab !== "search";
  $("grp").hidden = state.tab !== "search" || !(DATA.groups || []).length;
  $("grp").value = state.grp;
  $("add-cond").hidden = state.extra.length >= MAX_EXTRA;
  $("clear").hidden = !state.q;
  $("co-clear").hidden = !state.co;
  document.querySelectorAll("#filters .chip").forEach((c) => c.setAttribute("aria-pressed", c.dataset.mfg === state.mfg));
  if (state.tab === "search") renderSearch();
  else if (state.tab === "hist") renderHist();
  else if (state.tab === "diff") renderDiff();
  else if (state.tab === "sup") renderSup();
  else renderFav();
  save();
  if (SUP) showSupNew();
}

// ── 최근 검색 기록 ─────────────────────────────────────────────
// 이 폰에만 저장(mr-hist, 즐겨찾기처럼 서버로 보내지 않음). 검색어·추가조건·제약사·생산형태를 한 묶음으로 기억하고,
// 눌러 보면 그 조건 그대로 다시 검색한다. 입력을 멈추고 1.5초 뒤, 결과가 1건 이상일 때만 남기며 최대 30개, 최근 것이 위.
const HIST_MAX = 30;
let hist = [];
try { hist = JSON.parse(store.get("mr-hist") || "[]"); } catch (e) {}
if (!Array.isArray(hist)) hist = [];
hist = hist.filter((h) => h && typeof h.q === "string").slice(0, HIST_MAX);
const saveHist = () => store.set("mr-hist", JSON.stringify(hist));
const histKey = (h) => JSON.stringify([h.q, h.ing || "", h.co || "", h.mfg || "all", h.extra || [], h.grp || "", h.orig || "", h.rep || ""]);

function recordHist() {
  if (state.tab !== "search") return;
  const e = {
    q: state.q.trim(), ing: state.ing, co: state.co.trim(), mfg: state.mfg, grp: state.grp, orig: state.orig, rep: state.rep, repName: state.repName,
    extra: state.extra.filter((x) => x.q.trim()).map((x) => ({ op: x.op, q: x.q.trim() })), t: Date.now(),
  };
  if (!e.q && !e.co && !e.grp && !e.orig && !e.rep && !e.extra.length) return;  // 조건이 하나도 없으면 남기지 않음
  if (!filtered().length) return;                // 결과가 없는 검색은 남기지 않음
  const top = hist[0];
  // 같은 검색을 이어서 타이핑한 경우(글리 → 글리프)는 앞 기록을 덮어써서 기록이 길어지지 않게
  if (top && e.t - top.t < 20000 && top.q && e.q.startsWith(top.q)
      && JSON.stringify([top.co, top.mfg, top.extra, top.grp || "", top.orig || "", top.rep || ""]) === JSON.stringify([e.co, e.mfg, e.extra, e.grp, e.orig, e.rep])) hist.shift();
  hist = [e, ...hist.filter((h) => histKey(h) !== histKey(e))].slice(0, HIST_MAX);
  saveHist();
}
let histTimer;
const histSoon = () => { clearTimeout(histTimer); histTimer = setTimeout(recordHist, 1500); };
// 검색 칸·필터·추가조건을 만지거나 목록의 성분 칩 등을 눌렀을 때만 기록 대상 (앱을 열 때 복원되는 값은 제외)
for (const ev of ["input", "change", "click"]) {
  document.addEventListener(ev, (e) => {
    if (state.tab === "search" && e.target.closest && e.target.closest("#searchrow, #filters, #extras, #extras-more, #grp, #list [data-q], #list [data-g], #list [data-o], #list [data-rep], #list #more")) histSoon();
  }, true);
}

const histTime = (t) => {
  const d = new Date(t), p = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
function renderHist() {
  $("meta").innerHTML = `<span><b>${hist.length}</b>개 기록</span>`;
  if (!hist.length) {
    $("list").innerHTML = `<p class="empty">아직 검색 기록이 없어요.<br>검색하면 여기에 자동으로 쌓여요.</p>`;
    return;
  }
  const sub = (h) => [
    ...(h.extra || []).map((x) => (x.op === "or" ? "또는 " : "그리고 ") + x.q),
    h.co ? "제약사 " + h.co : "",
    h.orig ? "오리지널 " + h.orig + " 대체" : "",
    h.rep ? "같은 성분·함량 " + (h.repName || "") : "",
    h.grp ? "약효군 " + h.grp : "",
    h.mfg === "self" ? "자체생산" : h.mfg === "consigned" ? "위탁생산" : "",
    h.ing ? "같은 성분만" : "",
  ].filter(Boolean).join(" · ");
  $("list").innerHTML = `<div class="fav-missing"><span>이 폰에만 저장돼요 (최대 ${HIST_MAX}개)</span><button type="button" id="hist-clear">전체 삭제</button></div>`
    + hist.map((h, i) => `<div class="hist-item">
      <button type="button" class="hist-go" data-h="${i}"><span class="hist-q">${esc(h.q || (h.orig ? "오리지널 대체" : h.rep ? "공급부족 대체" : "(검색어 없음)"))}</span>${sub(h) ? `<span class="hist-sub">${esc(sub(h))}</span>` : ""}</button>
      <span class="hist-time">${histTime(h.t)}</span>
      <button type="button" class="hist-del" data-hd="${i}" aria-label="이 기록 지우기">×</button>
    </div>`).join("");
}
function restoreHist(h) {
  Object.assign(state, { tab: "search", q: h.q, ing: h.ing || "", co: h.co || "", grp: (DATA.groups || []).includes(h.grp) ? h.grp : "", orig: h.orig && rows.some((r) => r[6] === h.orig) ? h.orig : "", rep: h.rep && REPROWS.has(h.rep) ? h.rep : "", repName: h.rep && REPROWS.has(h.rep) ? h.repName || "" : "", mfg: h.mfg || "all", extra: (h.extra || []).slice(0, MAX_EXTRA).map((x) => ({ op: x.op === "or" ? "or" : "and", q: x.q })), shown: PAGE });
  $("q").value = state.q; $("co").value = state.co; $("grp").value = state.grp;
  drawExtras(); render(); window.scrollTo(0, 0); histSoon();
}

function search(q, exact) {
  // 즐겨찾기 탭에서 품목을 눌렀을 때는 검색 탭에 남아 있던 제약사·생산형태 조건 때문에
  // 그 품목이 안 보일 수 있으므로 조건을 풀고 찾는다. 검색 탭 안의 성분 칩은 조건을 그대로 둔다.
  if (state.tab !== "search") { state.co = ""; state.mfg = "all"; state.grp = ""; state.orig = ""; state.rep = ""; state.repName = ""; $("co").value = ""; state.extra = []; drawExtras(); }
  state.q = q; state.ing = exact ? q : ""; state.tab = "search"; state.shown = PAGE;
  $("q").value = q; render(); window.scrollTo(0, 0);
}

let timer;
// 입력값은 바로 state에 넣고 다시 그리기만 늦춘다 - 값까지 늦추면 0.15초 안에 다른 칸을 입력할 때 앞 칸 입력이 사라진다
const renderSoon = () => { state.shown = PAGE; clearTimeout(timer); timer = setTimeout(render, 150); };
$("co").addEventListener("input", (e) => { state.co = e.target.value; $("co-clear").hidden = !state.co; renderSoon(); });
$("co-clear").addEventListener("click", () => { state.co = ""; $("co").value = ""; state.shown = PAGE; render(); $("co").focus(); });
$("co").addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.blur(); });
$("q").addEventListener("input", (e) => { state.q = e.target.value; state.ing = ""; renderSoon(); });
$("q").addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.blur(); });
$("clear").addEventListener("click", () => { search(""); $("q").focus(); });
$("sort").addEventListener("change", (e) => { state.sort = e.target.value; state.shown = PAGE; render(); });
$("tab-search").addEventListener("click", () => { state.tab = "search"; render(); });
// 전체리셋: 검색어·추가조건·제약사·생산형태·정렬을 모두 처음 상태로 (즐겨찾기는 그대로)
$("reset-all").addEventListener("click", () => {
  Object.assign(state, { tab: "search", q: "", co: "", sort: "rate", mfg: "all", extra: [], ing: "", grp: "", orig: "", rep: "", repName: "", shown: PAGE });
  $("q").value = ""; $("co").value = ""; $("sort").value = "rate"; $("grp").value = "";
  drawExtras(); render(); window.scrollTo(0, 0);
});
$("tab-fav").addEventListener("click", () => { state.tab = "fav"; render(); window.scrollTo(0, 0); });
$("tab-hist").addEventListener("click", () => { state.tab = "hist"; render(); window.scrollTo(0, 0); });
$("tab-diff").addEventListener("click", () => { state.tab = "diff"; render(); window.scrollTo(0, 0); });
$("tab-sup").addEventListener("click", () => { state.tab = "sup"; render(); window.scrollTo(0, 0); loadSupply(); });
$("grp").addEventListener("change", (e) => { state.grp = e.target.value; state.shown = PAGE; render(); });

// 약효군 칩을 누르면 그 약효군만 보기 (검색 화면에서는 다른 조건은 그대로, 다른 탭에서는 조건을 풀고 이동)
function goGroup(name) {
  if (state.tab !== "search") {
    Object.assign(state, { q: "", ing: "", co: "", mfg: "all", extra: [], orig: "", rep: "", repName: "" });
    $("q").value = ""; $("co").value = ""; drawExtras();
  }
  state.grp = name; state.tab = "search"; state.shown = PAGE;
  render(); window.scrollTo(0, 0);
}

// 오리지널 이름을 누르면 그 오리지널의 대체 제품(같은 대조의약품)만 모아 보기 (2026-12-24)
// 다른 조건은 모두 풀고 오리지널만 남긴다 - 이어서 검색칸에 "20mg"처럼 쳐서 좁힐 수 있음. 정렬은 그대로(기본 코드순)
function goOrig(name) {
  Object.assign(state, { tab: "search", q: "", ing: "", co: "", mfg: "all", extra: [], grp: "", orig: name, rep: "", repName: "", shown: PAGE });
  $("q").value = ""; $("co").value = ""; drawExtras();
  render(); window.scrollTo(0, 0);
}

// ── 공급부족·중단 (2026-12-30) ─────────────────────────────────────
// Druginform 공개 목록(식약처 보고, 매일 밤 갱신)을 요율표 서버(/api/supply)를 거쳐 받아 폰에서 읽는다.
// 요율표 품목과는 식약처 품목번호(행[13])로, 같은 성분·함량 대체 품목은 묶음 대표 품목번호(행[14] = /same/ 링크 번호)로 짝짓는다.
// 받은 목록은 이 폰에 6시간 보관(mr-supply) - 인터넷이 없어도 마지막 목록을 보여 준다.
const SUP_KEY = "mr-supply", SUP_HOURS = 6;
const SUP_LABEL = { short: "공급부족", stopped: "공급중단", planned: "공급중단 예정" };
let SUP = null, SUPMAP = new Map(), supErr = "", supLoading = false;
function setSup(s) {
  SUP = s; SUPMAP = new Map();
  for (const g of s.groups) for (const it of g.items) SUPMAP.set(it.seq, { st: it.st, g: g.name });
}
try { const s = JSON.parse(store.get(SUP_KEY) || "null"); if (s && Array.isArray(s.groups)) setSup(s); } catch (e) {}
function parseSupply(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const t = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : "");
  const groups = [...doc.querySelectorAll("section.supply-group")].map((sec) => {
    const same = sec.querySelector('a.supply-alt[href^="/same/"]');
    return {
      name: t(sec.querySelector(".supply-name")),
      rep: same ? same.getAttribute("href").split("/same/")[1] : "",
      items: [...sec.querySelectorAll("a.seo-item")].map((a) => ({
        seq: ((a.getAttribute("href") || "").match(/item=(\d+)/) || [])[1] || "",
        st: a.dataset.state || "short",
        name: t(a.querySelector(".seo-item-name")),
        meta: t(a.querySelector(".seo-item-meta")),
      })),
    };
  }).filter((g) => g.items.length);
  if (!groups.length) throw new Error("empty");
  return { at: Date.now(), groups };
}
async function loadSupply(force) {
  if (supLoading) return;
  if (!force && SUP && Date.now() - SUP.at < SUP_HOURS * 36e5) return;
  const token = store.get("mr-token");
  if (!token) return;
  supLoading = true; supErr = "";
  if (state.tab === "sup") renderSup();
  try {
    const res = await fetch("/api/supply", { headers: { authorization: "Bearer " + token }, cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const s = parseSupply(await res.text());
    setSup(s); store.set(SUP_KEY, JSON.stringify(s));
  } catch (e) {
    supErr = SUP ? "인터넷이 안 돼 마지막으로 받은 목록을 보여 드려요." : "공급부족 목록을 받지 못했어요. 인터넷 연결을 확인해 주세요.";
  } finally {
    supLoading = false;
    if (DATA) { render(); checkSupNew(); }
  }
}
function supBadge(r) {
  const s = r[13] && SUPMAP.get(r[13]);
  return s ? `<button type="button" class="sup-badge ${s.st}" data-supgo="${esc(s.g)}">${SUP_LABEL[s.st] || "공급부족"}</button>` : "";
}
// 묶음마다: 공급 보고 품목(요율표에 있으면 표시) + 요율표 안의 같은 성분·함량 대체 품목(공급 보고 없는 것, 코드순 3개 미리보기)
function supInfo(g) {
  const reported = new Set(g.items.map((x) => x.seq));
  const alts = (g.rep && REPROWS.get(g.rep) || []).filter((i) => !reported.has(rows[i][13]) && !SUPMAP.has(rows[i][13]));
  // 고객용 화면에서는 요율 순서가 드러나지 않게 품목명 가나다순(검색 화면과 같은 규칙)
  if (cust) alts.sort((a, b) => KO.compare(String(rows[a][4]), String(rows[b][4])));
  else alts.sort((a, b) => (typeof rows[b][1] === "number" ? rows[b][1] : -1) - (typeof rows[a][1] === "number" ? rows[a][1] : -1));
  const mine = g.items.filter((x) => SEQROWS.has(x.seq));
  return { alts, mine, rel: alts.length > 0 || mine.length > 0 };
}
const SUP_STEP = 40;
let supShown = SUP_STEP;
function renderSup() {
  if (!SUP) {
    $("meta").innerHTML = `<span>공급부족·중단 의약품</span>`;
    $("list").innerHTML = supLoading ? `<p class="empty">공급부족 목록을 받는 중…</p>`
      : `<p class="empty">${esc(supErr || "공급부족 목록을 받는 중…")}</p>${supErr ? `<button class="more" id="sup-retry">다시 받기</button>` : ""}`;
    return;
  }
  const all = supAll();
  const relN = all.filter(([, x]) => x.rel).length;
  const nItems = SUP.groups.reduce((n, g) => n + g.items.length, 0);
  const at = new Date(SUP.at), p2 = (n) => String(n).padStart(2, "0");
  $("meta").innerHTML = `<span><b>${nItems.toLocaleString()}</b>개 품목 · 식약처 보고</span><span>${at.getMonth() + 1}/${at.getDate()} ${p2(at.getHours())}:${p2(at.getMinutes())} 받음</span>`;
  // 검색칸은 다시 그리지 않는다(입력 중 글자가 사라지지 않게) - 아래 묶음 목록만 바꾼다
  if (!$("sup-q")) {
    $("list").innerHTML = `<div class="sup-top">
      <div class="sup-filter"><button type="button" class="chip" data-supf="new" hidden></button><button type="button" class="chip" data-supf="rel"></button><button type="button" class="chip" data-supf="all"></button></div>
      <div class="search sup-search"><input id="sup-q" type="search" autocomplete="off" placeholder="제품명·성분·회사로 거르기" aria-label="공급부족 목록 거르기"></div>
      <p class="sup-note">식약처에 제약사가 보고한 공급부족·공급중단 중 판매 중이고 재개가 확인되지 않은 품목(Druginform 매일 갱신). 정상화 예상일은 제약사 보고 기준이고,
      "같은 성분·함량"은 대체조제 가능 여부와 별개예요.</p>
      <p class="sup-note warn" id="sup-warn" hidden></p>
    </div><div id="sup-body"></div>`;
    $("sup-q").value = state.supQ;
    $("sup-q").addEventListener("input", (e) => { state.supQ = e.target.value; supShown = SUP_STEP; renderSupBody(); });
    $("sup-q").addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.blur(); });
  }
  const [b0, b1, b2] = document.querySelectorAll(".sup-filter .chip");
  const newN = SUPNEW.size ? all.filter(([g]) => g.items.some((it) => SUPNEW.has(it.seq))).length : 0;
  if (!newN) supOnlyNew = false;
  b0.hidden = !newN; b0.textContent = `새로 생김 ${newN}`;
  b1.textContent = `요율표 관련 ${relN}`; b2.textContent = `전체 ${SUP.groups.length}`;
  b0.setAttribute("aria-pressed", supOnlyNew);
  b1.setAttribute("aria-pressed", !supOnlyNew && !state.supAll); b2.setAttribute("aria-pressed", !supOnlyNew && state.supAll);
  if ($("sup-q").value !== state.supQ) $("sup-q").value = state.supQ;
  $("sup-warn").textContent = supErr; $("sup-warn").hidden = !supErr;
  renderSupBody(all);
}
const supAll = () => SUP.groups.map((g) => [g, supInfo(g)]);
function renderSupBody(all = supAll()) {
  const q = norm(state.supQ);
  const list = all.filter(([g, x]) => (supOnlyNew ? g.items.some((it) => SUPNEW.has(it.seq)) : state.supAll || x.rel)
    && (!q || norm(g.name + "|" + g.items.map((it) => it.name + "|" + it.meta).join("|")).includes(q)));
  if (!list.length) { $("sup-body").innerHTML = `<p class="empty">맞는 품목이 없어요.${state.supAll ? "" : "<br>[전체]를 눌러 보세요."}</p>`; return; }
  const rateTxt = (i) => `<span class="sup-rate">코드 ${esc(rows[i][1])}</span>`;
  $("sup-body").innerHTML = list.slice(0, supShown).map(([g, x]) => `<section class="sup-grp">
      <div class="sup-h"><h3>${esc(g.name)}</h3><button type="button" class="share" data-supshare="${SUP.groups.indexOf(g)}" data-supn="${esc(g.name)}" aria-label="공급부족 대체 안내 공유(요율 제외)">공유</button></div>
      ${g.items.map((it) => `<div class="sup-item">
        <div class="sup-main"><span class="sup-name">${esc(it.name)}</span><span class="sup-meta">${esc(it.meta)}</span>
        ${SEQROWS.has(it.seq) ? `<span class="sup-mine">요율표 품목 ${rateTxt(SEQROWS.get(it.seq)[0])}</span>` : ""}</div>
        <span class="sup-badge ${it.st}">${SUP_LABEL[it.st] || "공급부족"}</span></div>`).join("")}
      ${x.alts.length ? `<div class="sup-alts"><div class="sup-alts-h">요율표 대체 품목(같은 성분·함량, 공급 보고 없음) ${x.alts.length}개</div>
        ${x.alts.slice(0, 3).map((i) => `<div class="sup-alt"><span>${esc(rows[i][4])} · ${esc(rows[i][2])}</span>${rateTxt(i)}</div>`).join("")}
        <button type="button" class="sup-go" data-rep="${esc(g.rep)}" data-repn="${esc(g.name)}">${x.alts.length}개 모두 보기 →</button></div>`
        : x.mine.length ? `<div class="sup-alts none">요율표에 같은 성분·함량의 다른 품목 없음</div>` : ""}
    </section>`).join("")
    + (list.length > supShown ? `<button class="more" id="sup-more">${Math.min(list.length - supShown, SUP_STEP)}개 더 보기 (남은 ${list.length - supShown}개)</button>` : "");
  const more = $("sup-more");
  if (more) more.onclick = () => { supShown += SUP_STEP; renderSupBody(); };
}
// 공급부족 대체 안내 공유(2026-12-30): 원장님께 보내는 글. 코드(요율)는 절대 넣지 않는다.
// 대체 품목은 요율표 안의 같은 성분·함량·공급 보고 없는 제품을 코드순으로 최대 10개(순서만 코드순, 숫자는 안 나감)
const SUP_SHARE_MAX = 10;
function supShareText(g) {
  const was = cust; cust = false;           // 공유 글의 대체 품목 순서는 화면 모드와 상관없이 코드순
  const { alts } = supInfo(g);
  cust = was;
  const at = new Date(SUP.at);
  const lines = [`[공급부족 안내] ${g.name}`, ""];
  for (const it of g.items) lines.push(`- ${it.name}`, `  ${SUP_LABEL[it.st] || "공급부족"}${it.meta ? " · " + it.meta : ""}`);
  lines.push(`※ 식약처 의약품안전나라 보고 기준(${at.getMonth() + 1}/${at.getDate()} 확인). 정상화 예상일은 제약사 보고라 달라질 수 있어요.`);
  if (alts.length) {
    lines.push("", "같은 성분·함량, 공급 보고 없는 제품");
    for (const i of alts.slice(0, SUP_SHARE_MAX)) {
      const r = rows[i];
      lines.push(`- ${r[4]} · ${r[2]}${hasPrice(r[5]) ? ` · 약가 ${won(r[5])}` : ""}${r[7] ? ` · 보험코드 ${r[7]}` : ""}`);
    }
    if (alts.length > SUP_SHARE_MAX) lines.push(`외 ${alts.length - SUP_SHARE_MAX}개`);
    lines.push("※ 대체조제 가능 여부는 따로 확인해 주세요.");
  }
  return lines.join("\n");
}

// ── 새 공급부족 알림 (2026-12-31) ───────────────────────────────────
// 이 폰이 이미 본 공급 보고 품목번호(mr-sup-seen)와 비교해, 새로 생긴 보고 중 요율표 관련(요율표 품목이거나 요율표 대체 품목이 있음)
// 묶음이 있으면 목록 위에 한 줄로 알린다. 누르면 공급부족 탭의 [새로 생김]만 보기, ×는 그냥 닫기 - 둘 다 "봤음"으로 기록.
// 처음 쓰는 폰은 지금 목록을 모두 본 것으로 두고 알리지 않는다. 요율표와 관계없는 새 보고는 알리지 않고 바로 봤음 처리.
const SEEN_KEY = "mr-sup-seen";
let SUPNEW = new Set(), supOnlyNew = false, supPending = [];
function checkSupNew() {
  if (!SUP || !DATA || !rows.length || rows[0].length < 15) return;   // 품목번호가 없는 옛 데이터면 건너뜀
  let seen;
  try { seen = JSON.parse(store.get(SEEN_KEY) || "null"); } catch (e) { seen = null; }
  const now = SUP.groups.flatMap((g) => g.items.map((it) => it.seq)).filter(Boolean);
  if (!Array.isArray(seen)) { store.set(SEEN_KEY, JSON.stringify(now)); supPending = []; showSupNew(); return; }
  const seenSet = new Set(seen);
  const fresh = [], quiet = [];
  for (const g of SUP.groups) {
    const nw = g.items.filter((it) => it.seq && !seenSet.has(it.seq));
    if (!nw.length) continue;
    (supInfo(g).rel ? fresh : quiet).push(...nw.map((it) => it.seq));
  }
  // 목록에서 빠진 옛 번호는 버리고(무한히 커지지 않게), 관계없는 새 보고는 바로 봤음
  const keep = new Set(now);
  store.set(SEEN_KEY, JSON.stringify([...seen.filter((x) => keep.has(x)), ...quiet]));
  supPending = fresh;
  showSupNew();
}
function showSupNew() {
  const box = $("supnew");
  if (!supPending.length || state.tab === "sup") { box.hidden = true; return; }
  const set = new Set(supPending);
  const groups = SUP.groups.filter((g) => g.items.some((it) => set.has(it.seq)));
  const withAlt = groups.filter((g) => supInfo(g).alts.length).length;
  const favSeqs = new Set(favs.map((k) => BYKEY.get(k)).filter(Boolean).map((r) => r[13]).filter(Boolean));
  const favHit = supPending.some((q) => favSeqs.has(q));
  $("supnew-go").innerHTML = `<b>새 공급부족 ${groups.length}건</b>${withAlt ? ` · 요율표 대체 품목 있음 ${withAlt}건` : ""}${favHit ? " · 즐겨찾기 품목 포함" : ""} <span>보기 ›</span>`;
  box.hidden = false;
}
function markSupSeen() {
  let seen;
  try { seen = JSON.parse(store.get(SEEN_KEY) || "[]"); } catch (e) { seen = []; }
  store.set(SEEN_KEY, JSON.stringify([...new Set([...(Array.isArray(seen) ? seen : []), ...supPending])]));
  supPending = []; $("supnew").hidden = true;
}
$("supnew-go").addEventListener("click", () => {
  SUPNEW = new Set(supPending); supOnlyNew = true; markSupSeen();
  Object.assign(state, { tab: "sup", supQ: "" }); supShown = SUP_STEP;
  render(); window.scrollTo(0, 0);
});
$("supnew-x").addEventListener("click", markSupSeen);

// ── 품목 비교해서 보내기 (2026-12-31) ──────────────────────────────
// 카드의 [비교]로 2~3개를 담아 원장님께 보내는 글. 코드(요율)는 넣지 않는다. 담은 목록은 앱을 닫으면 비워짐.
const CMP_MAX = 3;
let cmp = [];
function cmpUpdate() {
  cmp = cmp.filter((k) => BYKEY.has(k));
  document.querySelectorAll("[data-cmp]").forEach((b) => {
    const on = cmp.includes(b.dataset.cmp);
    b.setAttribute("aria-pressed", on); b.textContent = on ? "✓ 비교 담음" : "＋ 비교 담기";
  });
  $("cmpbar").hidden = !cmp.length;
  document.body.classList.toggle("has-cmp", cmp.length > 0);
  $("cmp-n").textContent = `비교 ${cmp.length}/${CMP_MAX}개`;
  $("cmp-send").disabled = cmp.length < 2;
  $("cmp-send").textContent = cmp.length < 2 ? "1개 더 담아 주세요" : "비교해서 보내기";
}
function toggleCmp(k) {
  if (cmp.includes(k)) cmp = cmp.filter((x) => x !== k);
  else if (cmp.length >= CMP_MAX) { toast(`비교는 ${CMP_MAX}개까지 담을 수 있어요.`); return; }
  else cmp.push(k);
  cmpUpdate();
}
const mfgText = (m) => (m ? String(m).replace(/^위탁생산 · /, "위탁생산(") + (String(m).startsWith("위탁생산 · ") ? ")" : "") : "확인 안 됨");
function cmpText() {
  const rs = cmp.map((k) => BYKEY.get(k)).filter(Boolean);
  const lines = ["[품목 비교]"];
  rs.forEach((r, n) => {
    const [ing, , co, mfg, name, price, orig, ins, pack, , , , bio] = r;
    const s = r[13] && SUPMAP.get(r[13]);
    lines.push("", `${n + 1}) ${name}`, `- 제약사: ${co}`);
    if (ing) lines.push(`- 성분: ${ing}`);
    lines.push(`- 약가: ${hasPrice(price) ? won(price) : "-"}`);
    if (pack) lines.push(`- 포장: ${String(pack).replace(/\s*,\s*/g, ", ")}`);
    lines.push(`- 생동: ${bio || "-"}`, `- 제조: ${mfgText(mfg)}`);
    if (orig) lines.push(`- 오리지널: ${orig}`);
    if (ins) lines.push(`- 보험코드: ${ins}`);
    if (s) lines.push(`- 공급: ${SUP_LABEL[s.st] || "공급부족"} 보고(식약처)`);
  });
  return lines.join("\n");
}
$("cmp-send").addEventListener("click", () => { if (cmp.length >= 2) shareOut("품목 비교", cmpText()); });
$("cmp-clear").addEventListener("click", () => { cmp = []; cmpUpdate(); });

// 공급부족 대체 품목 모아 보기(같은 성분·함량 묶음). 다른 조건은 풀고 정렬은 그대로
function goRep(rep, name) {
  Object.assign(state, { tab: "search", q: "", ing: "", co: "", mfg: "all", extra: [], grp: "", orig: "", rep, repName: name, shown: PAGE });
  $("q").value = ""; $("co").value = ""; drawExtras();
  render(); window.scrollTo(0, 0); histSoon();
}

// 고객용 화면 켜기·끄기
function applyCust() {
  document.body.classList.toggle("cust", cust);
  $("cust").setAttribute("aria-pressed", cust);
  $("cust").textContent = cust ? "요율 숨김 중" : "요율 숨기기";
}
$("cust").addEventListener("click", () => {
  cust = !cust; store.set("mr-cust", cust ? "1" : "0");
  applyCust(); render();
});
applyCust();

// 제품 정보 공유: 요율(코드)은 절대 넣지 않는다 - 원장님·약국에 보내도 되는 정보만
function shareText(r) {
  const [ing, , co, , name, price, orig, ins, pack, useIdx, effIdx, , bio] = r;
  const head = [
    name, co ? `제약사: ${co}` : "", ing ? `성분: ${ing}` : "", orig ? `오리지널: ${orig}` : "", bio ? `생동성시험: ${bio}` : "",
    hasPrice(price) ? `약가: ${won(price)}` : "", pack ? `포장: ${String(pack).replace(/\s*,\s*/g, ", ")}` : "",
    ins ? `보험코드: ${ins}` : "",
  ].filter(Boolean).join("\n");
  const eff = textAt(effIdx), use = textAt(useIdx);
  return [head, eff ? `[효능효과]\n${eff}` : "", use ? `[용법용량]\n${use}` : ""].filter(Boolean).join("\n\n");
}
async function shareRow(r) { return shareOut(r[4], shareText(r)); }
async function shareOut(title, text) {
  try {
    if (navigator.share) { await navigator.share({ title, text }); return; }
  } catch (e) { if (e && e.name === "AbortError") return; }
  try {
    await navigator.clipboard.writeText(text);
    toast("제품 정보를 복사했어요. 붙여넣어 보내세요. (코드·요율은 빠져 있어요)");
  } catch (e) { toast("이 브라우저에서는 공유할 수 없어요."); }
}
$("filters").addEventListener("click", (e) => {
  const c = e.target.closest(".chip");
  if (!c) return;
  state.mfg = c.dataset.mfg; state.shown = PAGE; render();
});
$("list").addEventListener("click", (e) => {
  const go = e.target.closest("[data-h]");
  if (go) { const h = hist[+go.dataset.h]; if (h) restoreHist(h); return; }
  const hd = e.target.closest("[data-hd]");
  if (hd) { hist.splice(+hd.dataset.hd, 1); saveHist(); renderHist(); return; }
  if (e.target.closest("#hist-clear")) { hist = []; saveHist(); renderHist(); return; }
  const cb = e.target.closest("[data-cmp]");
  if (cb) { toggleCmp(cb.dataset.cmp); return; }
  const ss = e.target.closest("[data-supshare]");
  if (ss) {
    // 목록이 뒤에서 새로 받아져 순서가 바뀌었을 수 있으니 이름으로 한 번 더 확인
    let g = SUP && SUP.groups[+ss.dataset.supshare];
    if (SUP && (!g || g.name !== ss.dataset.supn)) g = SUP.groups.find((x) => x.name === ss.dataset.supn);
    if (g) shareOut(g.name + " 공급부족 안내", supShareText(g));
    return;
  }
  const sh = e.target.closest("[data-share]");
  if (sh) { const r = BYKEY.get(sh.dataset.share); if (r) shareRow(r); return; }
  const rp = e.target.closest("[data-rep]");
  if (rp) { goRep(rp.dataset.rep, rp.dataset.repn || ""); return; }
  const sg = e.target.closest("[data-supgo]");
  if (sg) { supOnlyNew = false; Object.assign(state, { tab: "sup", supQ: sg.dataset.supgo, supAll: true }); render(); window.scrollTo(0, 0); return; }
  const sf = e.target.closest("[data-supf]");
  if (sf) { supOnlyNew = sf.dataset.supf === "new"; if (!supOnlyNew) state.supAll = sf.dataset.supf === "all"; supShown = SUP_STEP; render(); return; }
  if (e.target.closest("#sup-retry")) { loadSupply(true); return; }
  const oc = e.target.closest("[data-o]");
  if (oc) { goOrig(oc.dataset.o); return; }
  const gc = e.target.closest("[data-g]");
  if (gc) { goGroup(gc.dataset.g); return; }
  const dm = e.target.closest("[data-dmore]");
  if (dm) { diffShown[dm.dataset.dmore] = (diffShown[dm.dataset.dmore] || DIFF_STEP) + DIFF_STEP; renderDiff(); return; }
  const f = e.target.closest("[data-fav]");
  if (f) {
    toggleFav(f.dataset.fav);
    if (state.tab === "fav") { renderFav(); return; }
    // 검색 화면은 다시 그리지 않고 같은 품목의 별만 바꾼다(스크롤 위치 유지)
    const on = isFav(f.dataset.fav);
    document.querySelectorAll(`[data-fav="${CSS.escape(f.dataset.fav)}"]`).forEach((b) => {
      b.setAttribute("aria-pressed", on); b.textContent = on ? "★" : "☆";
    });
    return;
  }
  if (e.target.closest("#fav-clean")) {
    const keys = new Set(rows.map(favKey));
    favs = favs.filter((k) => keys.has(k));
    store.set("mr-favs", JSON.stringify(favs));
    renderFav();
    return;
  }
  const t = e.target.closest("[data-q], #more");
  if (!t) return;
  if (t.id === "more") { state.shown += PAGE; renderSearch(); return; }
  search(t.dataset.q, t.classList.contains("ing"));
});
$("meta").addEventListener("click", (e) => {
  if (e.target.closest("#rep-off")) { state.rep = ""; state.repName = ""; state.shown = PAGE; render(); histSoon(); return; }
  if (e.target.closest("#orig-off")) { state.orig = ""; state.shown = PAGE; render(); histSoon(); return; }
  if (!e.target.closest("#ing-off")) return;
  state.ing = ""; state.shown = PAGE; render();
});

// ── 추가조건 줄 ───────────────────────────────────────────────
function drawExtras() {
  // 조건이 있으면 버튼은 ＋만 남겨 같은 줄의 자리를 아낀다
  $("add-cond").textContent = state.extra.length ? "＋" : "＋ 추가조건";
  $("add-cond").setAttribute("aria-label", "추가조건 넣기");
  // 첫 번째 조건은 버튼과 같은 줄, 두 번째부터는 아래로 한 줄씩
  const rowHtml = (x, k) => `
    <div class="extra" data-k="${k}">
      <select aria-label="조건 ${k + 2} 합치는 방법">
        <option value="and"${x.op === "and" ? " selected" : ""}>그리고</option>
        <option value="or"${x.op === "or" ? " selected" : ""}>또는</option>
      </select>
      <input type="search" inputmode="search" autocomplete="off" placeholder="추가 검색어" value="${esc(x.q)}" aria-label="추가 검색어 ${k + 1}">
      <button type="button" class="del" aria-label="이 조건 지우기">×</button>
    </div>`;
  $("extras").innerHTML = state.extra.slice(0, 1).map(rowHtml).join("");
  $("extras-more").innerHTML = state.extra.slice(1).map((x, k) => rowHtml(x, k + 1)).join("");
}
$("add-cond").addEventListener("click", () => {
  if (state.extra.length >= MAX_EXTRA) return;
  state.extra.push({ op: "and", q: "" });
  drawExtras(); render();
  const inputs = document.querySelectorAll(".extra input"), last = inputs[inputs.length - 1];
  last.focus();
  last.closest(".extra").scrollIntoView({ inline: "nearest", block: "nearest" });
});
for (const box of [$("extras"), $("extras-more")]) {
  box.addEventListener("input", (e) => {
    const row = e.target.closest(".extra"); if (!row || e.target.tagName !== "INPUT") return;
    state.extra[+row.dataset.k].q = e.target.value;
    renderSoon();
  });
  box.addEventListener("change", (e) => {
    const row = e.target.closest(".extra"); if (!row || e.target.tagName !== "SELECT") return;
    state.extra[+row.dataset.k].op = e.target.value; state.shown = PAGE; render();
  });
  box.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.tagName === "INPUT") e.target.blur(); });
  box.addEventListener("click", (e) => {
    const del = e.target.closest(".del"); if (!del) return;
    state.extra.splice(+del.closest(".extra").dataset.k, 1);
    state.shown = PAGE; drawExtras(); render();
  });
}
drawExtras();

$("q").value = state.q;
$("co").value = state.co;
$("sort").value = state.sort;

// 아래로 스크롤하면 위쪽 메뉴(헤더)를 접고, 위로 조금만 올려도 다시 보이게 (2026-12-24)
// 검색칸에 입력 중이거나 맨 위 근처면 항상 보임
{
  const hdr = document.querySelector("#app header");
  let lastY = scrollY;
  const showHdr = (on) => hdr.classList.toggle("hdr-off", !on);
  addEventListener("scroll", () => {
    const y = scrollY, a = document.activeElement;
    if (y < hdr.offsetHeight || (a && hdr.contains(a) && /^(INPUT|SELECT)$/.test(a.tagName))) { showHdr(true); lastY = y; return; }
    if (y > lastY + 10) { showHdr(false); lastY = y; }
    else if (y < lastY - 10) { showHdr(true); lastY = y; }
  }, { passive: true });
  hdr.addEventListener("focusin", () => showHdr(true));
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
startApp();

