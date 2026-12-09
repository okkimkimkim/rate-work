// 마인약품 요율표 PWA
// 1) 접속: 개인 코드 + 이 기기의 무작위 ID로 /api/activate → 토큰을 받아 보관 (기기 1대 고정은 서버가 판단)
// 2) 데이터: 토큰으로 /api/data를 받아 기기 안 캐시에 보관 → 다음부터는 캐시로 바로 띄우고 뒤에서 새 버전 확인
// 3) 화면: 검색(+생산형태 필터)·이달 변동·즐겨찾기 탭 + 상단 배너(banner.json)

const PAGE = 50;
const $ = (id) => document.getElementById(id);
const norm = (s) => String(s).toLowerCase().replace(/\s+/g, "");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
// 숫자가 아닌 약가(예: "비급여")가 오면 NaN원 대신 적힌 그대로 보여준다
const won = (v) => (v === "" || v == null ? "" : Number.isFinite(Number(v)) ? Number(v).toLocaleString("ko-KR") + "원" : String(v));

const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
};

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

async function startApp() {
  const token = store.get("mr-token");
  if (!token) { showGate(); return; }
  $("gate").hidden = true;
  $("app").hidden = false;
  loadBanner();

  const cached = await cachedData();
  if (cached) setData(cached.data);

  try {
    const res = await fetch("/api/data", {
      headers: { authorization: "Bearer " + token, ...(cached && cached.etag ? { "if-none-match": cached.etag } : {}) },
      cache: "no-store",
    });
    if (res.status === 304) { notice(""); return; }
    if (res.status === 401) {
      const body = await res.json().catch(() => ({}));
      store.del("mr-token");
      await clearData();
      showGate(body.message || "코드를 다시 입력해 주세요.");
      return;
    }
    if (!res.ok) throw new Error("HTTP " + res.status);
    const text = await res.text();
    await saveData(text, res.headers.get("etag") || "");
    setData(JSON.parse(text));
    notice("");
  } catch (err) {
    if (cached) notice("인터넷에 연결되지 않아 마지막으로 받은 요율표를 보여드려요.");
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
// 행 구조: [성분명, 코드, 제약사명, 제조형태, 품목명, 약가, 오리지널(대조의약품), 보험코드, 포장, 용법용량 번호, 효능효과 번호]
// 번호는 DATA.uses(같은 문구는 한 번만 담은 목록)의 위치, -1이면 없음 (build.py가 Druginform DB에서 채움)
const textAt = (k) => (typeof k === "number" && k >= 0 && DATA.uses ? DATA.uses[k] || "" : "");
// 효능효과·용법용량: 접힌 상태는 2줄 미리보기, 제목을 누르면 전체
const foldBox = (label, text) => (text
  ? `<details class="dose"><summary><span class="dose-label">${label}</span><span class="dose-prev">${esc(text)}</span></summary><div class="dose-full">${esc(text)}</div></details>`
  : "");
let DATA = null, rows = [], coNorm = [], hay = [];

function setData(d) {
  DATA = d;
  rows = d.rows || [];
  coNorm = rows.map((r) => norm(r[2]));
  hay = rows.map((r) => norm([r[0], r[2], r[4], r[6], r[7]].join("|")));
  $("src").textContent = d.source || "";
  render();
}

// extra: 추가조건 [{op: "and"|"or", q}] - 검색어 칸 아래에 최대 MAX_EXTRA줄
const MAX_EXTRA = 3;
// ing: 성분 칩을 눌렀을 때의 정확한 성분명 - 값이 있으면 맨 위 검색란은 A열이 이 값과 똑같은 행만 찾는다
let state = { tab: "search", q: "", co: "", sort: "rate", mfg: "all", extra: [], ing: "", shown: PAGE };
try { Object.assign(state, JSON.parse(store.get("rate-ui") || "{}"), { shown: PAGE }); } catch (e) {}
if (!Array.isArray(state.extra)) state.extra = [];
if (state.sort !== "rate" && state.sort !== "price") state.sort = "rate"; // 예전의 "기본순"(base)은 2026-12에 없앰 → 코드순
state.extra = state.extra.filter((x) => x && (x.op === "and" || x.op === "or")).slice(0, MAX_EXTRA)
  .map((x) => ({ op: x.op, q: String(x.q ?? "") }));
if (state.ing !== state.q) state.ing = "";
if (state.tab !== "fav") state.tab = "search"; // 예전의 'O월 변동' 탭은 2026-11에 없앰
const save = () => store.set("rate-ui", JSON.stringify({ tab: state.tab, q: state.q, co: state.co, sort: state.sort, mfg: state.mfg, extra: state.extra, ing: state.ing }));

// 즐겨찾기: 이 폰에만 저장. 보험코드로 기억해서 2달마다 데이터가 바뀌어도 그대로 남는다
// (보험코드는 행마다 유일 - 앞에 D가 붙은 다른 유통채널 행도 따로 구분됨). 최근에 추가한 것이 앞.
const favKey = (r) => (r[7] ? "e:" + r[7] : "n:" + r[2] + "|" + r[4]);
let favs = [];
try { favs = JSON.parse(store.get("mr-favs") || "[]"); } catch (e) {}
const isFav = (k) => favs.includes(k);
function toggleFav(k) {
  favs = isFav(k) ? favs.filter((x) => x !== k) : [k, ...favs];
  store.set("mr-favs", JSON.stringify(favs));
}

const mfgKind = (mfg) => (!mfg ? "unknown" : String(mfg).startsWith("위탁") ? "consigned" : "self");

function card(r) {
  const [ing, rate, co, mfg, name, price, orig, ins, pack, useIdx, effIdx] = r;
  const mfgCls = mfgKind(mfg);
  const k = favKey(r), on = isFav(k);
  return `<article class="card">
    <div class="body">
      <div class="namerow"><span class="name">${esc(name)}</span><button type="button" class="fav" data-fav="${esc(k)}" aria-pressed="${on}" aria-label="즐겨찾기">${on ? "★" : "☆"}</button></div>
      <div class="co">${esc(co)}${price !== "" && price != null ? ` · <span class="price">${won(price)}</span>` : ""}</div>
      <div class="chips">
        ${ing ? `<button class="ing" data-q="${esc(ing)}">${esc(ing)}</button>` : ""}
        <span class="mfg ${mfgCls}">${mfg ? esc(mfg) : "제조형태 확인불가"}</span>
      </div>
      ${orig ? `<div class="line">오리지널: ${esc(orig)}</div>` : ""}
      ${ins ? `<div class="line">보험 ${esc(ins)}</div>` : ""}
      ${foldBox("효능효과", textAt(effIdx))}
      ${foldBox("용법용량", textAt(useIdx))}
      ${pack ? `<div class="chips"><span class="tag">포장 ${esc(String(pack).replace(/\s*,\s*/g, ", "))}</span></div>` : ""}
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
  const idx = [];
  for (let i = 0; i < rows.length; i++) {
    if ((co && !coNorm[i].includes(co)) || (mfg !== "all" && mfgKind(rows[i][3]) !== mfg)) continue;
    let ok = true;
    conds.forEach((c, k) => {
      const hit = c.exact ? rows[i][0] === c.exact : c.terms.every((t) => hay[i].includes(t));
      ok = k === 0 ? hit : c.op === "or" ? ok || hit : ok && hit;
    });
    if (ok) idx.push(i);
  }
  const num = (v) => (typeof v === "number" ? v : -1);
  if (state.sort === "rate") idx.sort((a, b) => num(rows[b][1]) - num(rows[a][1]));
  if (state.sort === "price") idx.sort((a, b) => num(rows[b][5]) - num(rows[a][5]));
  return idx;
}

function renderSearch() {
  const idx = filtered();
  const conds = conditions();
  const filtering = conds.length || state.co || state.mfg !== "all";
  $("meta").innerHTML = `<span><b>${idx.length.toLocaleString()}</b>건${filtering ? "" : ` (전체)`}</span>${state.ing ? `<button type="button" id="ing-off" class="ing-off">같은 성분만 · 복합제도 보기</button>` : `<span>성분 칩을 누르면 같은 성분 비교</span>`}`;
  if (!idx.length) {
    const qText = [state.q.trim(), ...state.extra.filter((x) => x.q.trim()).map((x) => (x.op === "or" ? "또는 " : "그리고 ") + x.q.trim())]
      .filter(Boolean).join(" ");
    const what = [qText, state.co, state.mfg === "self" ? "자체생산" : state.mfg === "consigned" ? "위탁생산" : ""].filter(Boolean).join(" · ");
    $("list").innerHTML = `<p class="empty">“${esc(what)}”에 맞는 품목이 없습니다.<br>띄어쓰기를 바꾸거나 조건을 줄여 보세요.</p>`;
    return;
  }
  const html = idx.slice(0, state.shown).map((i) => card(rows[i])).join("");
  const rest = idx.length - state.shown;
  $("list").innerHTML = html + (rest > 0 ? `<button class="more" id="more">${Math.min(rest, PAGE)}건 더 보기 (남은 ${rest.toLocaleString()}건)</button>` : "");
}

function renderFav() {
  const pos = new Map(rows.map((r, i) => [favKey(r), i]));
  const found = favs.filter((k) => pos.has(k));
  const missing = favs.length - found.length;
  $("meta").innerHTML = `<span><b>${found.length}</b>개 즐겨찾기</span><span>☆를 누르면 추가·해제</span>`;
  const note = missing
    ? `<div class="fav-missing"><span>즐겨찾기 ${missing}개는 이번 요율표에 없어요.</span><button type="button" id="fav-clean">정리</button></div>`
    : "";
  $("list").innerHTML = note + (found.length
    ? found.map((k) => card(rows[pos.get(k)])).join("")
    : `<p class="empty">아직 즐겨찾기가 없어요.<br>검색 결과에서 품목 이름 옆 ☆를 눌러 모아 보세요.</p>`);
}

function render() {
  if (!DATA) return;
  for (const t of ["search", "hist", "fav"]) $("tab-" + t).setAttribute("aria-selected", state.tab === t);
  $("searchrow").hidden = $("filters").hidden = $("extras-more").hidden = state.tab !== "search";
  $("add-cond").hidden = state.extra.length >= MAX_EXTRA;
  $("clear").hidden = !state.q;
  $("co-clear").hidden = !state.co;
  document.querySelectorAll("#filters .chip").forEach((c) => c.setAttribute("aria-pressed", c.dataset.mfg === state.mfg));
  if (state.tab === "search") renderSearch();
  else if (state.tab === "hist") renderHist();
  else renderFav();
  save();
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
const histKey = (h) => JSON.stringify([h.q, h.ing || "", h.co || "", h.mfg || "all", h.extra || []]);

function recordHist() {
  if (state.tab !== "search") return;
  const e = {
    q: state.q.trim(), ing: state.ing, co: state.co.trim(), mfg: state.mfg,
    extra: state.extra.filter((x) => x.q.trim()).map((x) => ({ op: x.op, q: x.q.trim() })), t: Date.now(),
  };
  if (!e.q && !e.co && !e.extra.length) return;  // 조건이 하나도 없으면 남기지 않음
  if (!filtered().length) return;                // 결과가 없는 검색은 남기지 않음
  const top = hist[0];
  // 같은 검색을 이어서 타이핑한 경우(글리 → 글리프)는 앞 기록을 덮어써서 기록이 길어지지 않게
  if (top && e.t - top.t < 20000 && top.q && e.q.startsWith(top.q)
      && JSON.stringify([top.co, top.mfg, top.extra]) === JSON.stringify([e.co, e.mfg, e.extra])) hist.shift();
  hist = [e, ...hist.filter((h) => histKey(h) !== histKey(e))].slice(0, HIST_MAX);
  saveHist();
}
let histTimer;
const histSoon = () => { clearTimeout(histTimer); histTimer = setTimeout(recordHist, 1500); };
// 검색 칸·필터·추가조건을 만지거나 목록의 성분 칩 등을 눌렀을 때만 기록 대상 (앱을 열 때 복원되는 값은 제외)
for (const ev of ["input", "change", "click"]) {
  document.addEventListener(ev, (e) => {
    if (state.tab === "search" && e.target.closest && e.target.closest("#searchrow, #filters, #extras, #extras-more, #list [data-q], #list #more")) histSoon();
  }, true);
}

const histTime = (t) => {
  const d = new Date(t), p = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
function renderHist() {
  $("meta").innerHTML = `<span><b>${hist.length}</b>개 기록</span><span>누르면 그 조건으로 다시 검색</span>`;
  if (!hist.length) {
    $("list").innerHTML = `<p class="empty">아직 검색 기록이 없어요.<br>검색하면 여기에 자동으로 쌓여요.</p>`;
    return;
  }
  const sub = (h) => [
    ...(h.extra || []).map((x) => (x.op === "or" ? "또는 " : "그리고 ") + x.q),
    h.co ? "제약사 " + h.co : "",
    h.mfg === "self" ? "자체생산" : h.mfg === "consigned" ? "위탁생산" : "",
    h.ing ? "같은 성분만" : "",
  ].filter(Boolean).join(" · ");
  $("list").innerHTML = `<div class="fav-missing"><span>이 폰에만 저장돼요 (최대 ${HIST_MAX}개)</span><button type="button" id="hist-clear">전체 삭제</button></div>`
    + hist.map((h, i) => `<div class="hist-item">
      <button type="button" class="hist-go" data-h="${i}"><span class="hist-q">${esc(h.q || "(검색어 없음)")}</span>${sub(h) ? `<span class="hist-sub">${esc(sub(h))}</span>` : ""}</button>
      <span class="hist-time">${histTime(h.t)}</span>
      <button type="button" class="hist-del" data-hd="${i}" aria-label="이 기록 지우기">×</button>
    </div>`).join("");
}
function restoreHist(h) {
  Object.assign(state, { tab: "search", q: h.q, ing: h.ing || "", co: h.co || "", mfg: h.mfg || "all", extra: (h.extra || []).slice(0, MAX_EXTRA).map((x) => ({ op: x.op === "or" ? "or" : "and", q: x.q })), shown: PAGE });
  $("q").value = state.q; $("co").value = state.co;
  drawExtras(); render(); window.scrollTo(0, 0); histSoon();
}

function search(q, exact) {
  // 즐겨찾기 탭에서 품목을 눌렀을 때는 검색 탭에 남아 있던 제약사·생산형태 조건 때문에
  // 그 품목이 안 보일 수 있으므로 조건을 풀고 찾는다. 검색 탭 안의 성분 칩은 조건을 그대로 둔다.
  if (state.tab !== "search") { state.co = ""; state.mfg = "all"; $("co").value = ""; state.extra = []; drawExtras(); }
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
  Object.assign(state, { tab: "search", q: "", co: "", sort: "rate", mfg: "all", extra: [], ing: "", shown: PAGE });
  $("q").value = ""; $("co").value = ""; $("sort").value = "rate";
  drawExtras(); render(); window.scrollTo(0, 0);
});
$("tab-fav").addEventListener("click", () => { state.tab = "fav"; render(); window.scrollTo(0, 0); });
$("tab-hist").addEventListener("click", () => { state.tab = "hist"; render(); window.scrollTo(0, 0); });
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

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
startApp();
