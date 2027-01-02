"use strict";
/* AC-View 愛沢北斗例規集
   - config.js の apiUrl が空: ローカルモード（localStorage）
   - apiUrl あり: GAS（Google Apps Script）API モード */
const CFG = window.AC_VIEW_CONFIG || {};
const API_URL = (CFG.apiUrl || "").trim().replace(/\/$/, "");
const LS_KEY = "acview.rules.v1";
const TOKEN_KEY = "acview.adminToken";
const CATEGORIES = ["憲章", "細則", "布令"]; // 自律憲章に関する規則種別。通則・達報は細則に含む
const PRIVATE_CATEGORIES = ["総則", "私用細則", "布告", "規定書"]; // 私用規則の種別（私用細則は「細則」と表示）
const catLabel = (c) => (c === "私用細則" ? "細則" : c);
const isPrivate = (r) => PRIVATE_CATEGORIES.includes(r.category);
const FIELDS = ["憲章・規則規律", "交友・社会関係", "財政", "デジタル社会規範", "諸法"];
const STATUSES = ["現行", "未施行", "廃止", "下書き"];
const KANA_ROWS = ["あ", "か", "さ", "た", "な", "は", "ま", "や", "ら", "わ"];
const app = document.getElementById("app");

let rules = [];
let loaded = false;
let loadPromise = null;
let flashMessage = "";
let searchState = { q: "", mode: "name", categories: [...CATEGORIES], field: "", group: "現行", kana: "", sort: "number", view: "form" };

/* ---------- utils ---------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/[\s　]/g, "");
function fmtDate(iso) {
  if (!iso) return "―";
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return esc(iso);
  const y = +m[1], mo = +m[2], d = +m[3];
  // 令和: 2019-05-01 以降（2019年=令和元年）
  let era = "";
  if (y >= 2019) era = `令和${y - 2018 === 1 ? "元" : y - 2018}年${mo}月${d}日`;
  return era || `${y}年${mo}月${d}日`;
}
function kanaRow(reading) {
  const first = String(reading || "").trim().charAt(0);
  const map = { あ: "あいうえお", か: "かきくけこがぎぐげご", さ: "さしすせそざじずぜぞ", た: "たちつてとだぢづでど", な: "なにぬねの", は: "はひふへほばびぶべぼぱぴぷぺぽ", ま: "まみむめも", や: "やゆよ", ら: "らりるれろ", わ: "わをん" };
  for (const row of KANA_ROWS) if (map[row].includes(first)) return row;
  return "";
}
const KANJI_NUM = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function kanjiToNum(s) {
  s = String(s || "");
  if (/^\d+$/.test(s)) return +s;
  let total = 0, cur = 0, seen = false;
  for (const ch of s) {
    if (ch in KANJI_NUM) { cur = KANJI_NUM[ch]; seen = true; }
    else if (ch === "十") { total += (cur || 1) * 10; cur = 0; seen = true; }
    else if (ch === "百") { total += (cur || 1) * 100; cur = 0; seen = true; }
  }
  return seen ? total + cur : 9999;
}
function numberSortKey(rule) {
  const catOrder = [...CATEGORIES, ...PRIVATE_CATEGORIES].indexOf(rule.category);
  const m = String(rule.number || "").match(/(?:細|布|通|達|総|第)([〇零一二三四五六七八九十百\d]+)/);
  const n = m ? kanjiToNum(m[1]) : 9999;
  const yearM = String(rule.number || "").match(/令和([〇零一二三四五六七八九十百\d]+)/);
  const y = yearM ? kanjiToNum(yearM[1]) : 9999;
  return [catOrder < 0 ? 99 : catOrder, y, n, rule.title || ""];
}
function amendmentLabel(text) {
  const m = String(text || "").match(/^令和([〇零一二三四五六七八九十百]+)(細|布)([〇零一二三四五六七八九十百]+)（(.+)）(?:による改正|による改題)?$/);
  if (m) return `${m[4]}（令和${m[1]}年${m[2] === "細" ? "細則" : "布令"}第${m[3]}号）`;
  const m2 = String(text || "").match(/^令和([〇零一二三四五六七八九十百]+)(細|布)([〇零一二三四五六七八九十百]+)(?:による改正|による改題)?$/);
  if (m2) return `（令和${m2[1]}年${m2[2] === "細" ? "細則" : "布令"}第${m2[3]}号）`;
  return String(text).replace(/による改正$/, "").replace(/による改題$/, "");
}
function formalNumber(r) {
  const n = String(r.number || "");
  const prefix = isPrivate(r) ? "[旧]" : "";
  let m = n.match(/^令和([〇零一二三四五六七八九十百]+)細([〇零一二三四五六七八九十百]+)$/);
  if (m) return `${prefix}令和${m[1]}年細則第${m[2]}号`;
  m = n.match(/^令和([〇零一二三四五六七八九十百]+)布([〇零一二三四五六七八九十百]+)$/);
  if (m) return `${prefix}令和${m[1]}年${r.category === "布告" ? "布告" : "布令"}第${m[2]}号`;
  m = n.match(/^令和([〇零一二三四五六七八九十百]+)・([〇零一二三四五六七八九十百]+)・([〇零一二三四五六七八九十百]+)$/);
  if (m) return `${prefix}令和${m[1]}年${m[2]}月${m[3]}日`;
  return prefix + n;
}
function enforcedText(rule) {
  if (rule.enforced) return fmtDate(rule.enforced) + " 施行";
  const m = String(rule.body || "").match(/本規則は(.+?)施行する。/);
  if (m) return m[1].replace(/から$/, "").replace(/に$/, "") + " 施行";
  const m2 = String(rule.body || "").match(/(令和[^。\n]*?布令で定める日)/);
  return m2 ? m2[1] + " 施行" : "施行日未定";
}
function statusBadge(status) {
  const cls = status === "現行" ? "current" : status === "廃止" ? "abolished" : status === "未施行" ? "pending" : "draft";
  return `<span class="badge ${cls}">${esc(status || "現行")}</span>`;
}
function highlight(text, q) {
  const t = esc(text);
  if (!q) return t;
  const idx = norm(text).indexOf(norm(q));
  if (idx < 0) return t;
  // 正規化で位置がずれる場合があるため、単純一致を優先
  const pos = text.indexOf(q);
  if (pos < 0) return t;
  return esc(text.slice(0, pos)) + "<mark>" + esc(text.slice(pos, pos + q.length)) + "</mark>" + esc(text.slice(pos + q.length));
}
function snippet(body, q) {
  if (!q) return "";
  const pos = String(body || "").indexOf(q);
  if (pos < 0) return "";
  const start = Math.max(0, pos - 40);
  return (start > 0 ? "…" : "") + highlight(String(body).slice(start, pos + q.length + 60).replace(/\n/g, " "), q) + "…";
}

/* ---------- data layer ---------- */
function seedRules() { return JSON.parse(JSON.stringify(window.AC_VIEW_SEED || [])); }
function loadLocal() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) { /* fallthrough */ }
  const seed = seedRules();
  localStorage.setItem(LS_KEY, JSON.stringify(seed));
  return seed;
}
function saveLocal() { localStorage.setItem(LS_KEY, JSON.stringify(rules)); }
async function apiGet(params) {
  const url = API_URL + "?" + new URLSearchParams(params).toString();
  const res = await fetch(url);
  if (!res.ok) throw new Error("APIエラー (" + res.status + ")");
  return res.json();
}
async function apiPost(payload) {
  // text/plain で送り、CORSプリフライトを避ける（GAS向け）
  const res = await fetch(API_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(payload) });
  if (!res.ok) throw new Error("APIエラー (" + res.status + ")");
  const data = await res.json();
  if (data && data.error) throw new Error(data.error);
  return data;
}
async function loadRules(admin) {
  if (!API_URL) { rules = loadLocal().map((r) => ({ ...r, category: normalizeCategory(r.category) })); loaded = true; return; }
  const token = sessionStorage.getItem(TOKEN_KEY) || "";
  if (admin && token) {
    const data = await apiPost({ action: "adminList", token });
    rules = data.rules || [];
  } else {
    const data = await apiGet({ action: "list" });
    rules = data.rules || [];
    if (!rules.length && !admin) {
      // GAS側が未投入でも、憲章だけは見えるようにする
      rules = seedRules();
    }
  }
  rules = rules.map((r) => ({ ...r, category: normalizeCategory(r.category) }));
  loaded = true;
}
function normalizeCategory(c) {
  if (c === "通則" || c === "達報") return "細則";
  return c;
}
function ruleVersions(rule) {
  let v = rule.versions;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch (e) { v = []; } }
  return Array.isArray(v) ? v.filter((x) => x && x.body) : [];
}
function publicRules() { return rules.filter((r) => r.status !== "下書き"); }

/* ---------- routing ---------- */
function route() {
  const hash = location.hash || "#/";
  const parts = hash.replace(/^#\//, "").split("/");
  window.scrollTo(0, 0);
  if (parts[0] === "rule" && parts[1]) {
    const vIdx = parts[2] === "v" && parts[3] !== undefined ? parseInt(parts[3], 10) : -1;
    return renderDetail(decodeURIComponent(parts[1]), Number.isNaN(vIdx) ? -1 : vIdx);
  }
  if (parts[0] === "help") return renderHelp();
  if (parts[0] === "admin") {
    if (parts[1] === "new") return renderForm(null);
    if (parts[1] === "edit" && parts[2]) return renderForm(decodeURIComponent(parts[2]));
    return renderAdmin();
  }
  return renderSearch();
}
window.addEventListener("hashchange", route);

/* ---------- 検索画面 ---------- */
function filteredRules() {
  const s = searchState;
  const q = norm(s.q);
  let list = publicRules().filter((r) => {
    if (!s.categories.includes(r.category)) return false;
    if (s.field && r.field !== s.field) return false;
    if (s.group === "旧私用規則") { if (!isPrivate(r)) return false; }
    else if (isPrivate(r) || r.status !== s.group) return false;
    if (s.kana && kanaRow(r.reading) !== s.kana) return false;
    if (q) {
      const hay = s.mode === "name" ? norm([r.title, r.reading].join(" "))
        : s.mode === "number" ? norm([r.number, formalNumber(r)].join(" "))
        : norm([r.title, r.reading, r.number, r.category, r.field, r.basis, r.body].join(" "));
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  if (s.sort === "promulgated") list.sort((a, b) => String(b.promulgated || "").localeCompare(String(a.promulgated || "")));
  else if (s.sort === "kana") list.sort((a, b) => String(a.reading || a.title).localeCompare(String(b.reading || b.title), "ja"));
  else if (s.sort === "updated") list.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  else list.sort((a, b) => {
    const ka = numberSortKey(a), kb = numberSortKey(b);
    for (let i = 0; i < ka.length; i++) { if (ka[i] < kb[i]) return -1; if (ka[i] > kb[i]) return 1; }
    return 0;
  });
  return list;
}
function renderSearch() {
  document.title = "AC-View｜愛沢北斗例規集";
  const s = searchState;
  const all = publicRules();
  const list = filteredRules();
  const charter = all.find((r) => r.id === "jiritsu-kensho");
  const placeholder = s.mode === "name" ? "規則名を入力してください"
    : s.mode === "number" ? "規則番号（例：令和八細十二）"
    : "キーワード（本文も検索）";
  app.innerHTML = `
  <div class="search-wrap">
    <form id="search-form">
      <div class="status-select-row">
        <select id="status" aria-label="表示する規則の状態">
          <option value="現行" ${s.group === "現行" ? "selected" : ""}>現行規則</option>
          <option value="未施行" ${s.group === "未施行" ? "selected" : ""}>未施行規則</option>
          <option value="廃止" ${s.group === "廃止" ? "selected" : ""}>廃止規則</option>
          <option value="旧私用規則" ${s.group === "旧私用規則" ? "selected" : ""}>旧私用規則</option>
        </select>
      </div>
      <div class="mode-row" role="radiogroup" aria-label="検索方法">
        <label><input type="radio" name="mode" value="name" ${s.mode === "name" ? "checked" : ""}>規則名</label>
        <label><input type="radio" name="mode" value="keyword" ${s.mode === "keyword" ? "checked" : ""}>キーワード</label>
        <label><input type="radio" name="mode" value="number" ${s.mode === "number" ? "checked" : ""}>規則番号</label>
        ${charter ? `<a class="shortcut-btn" href="#/rule/${encodeURIComponent(charter.id)}">自律憲章</a>` : ""}
      </div>
      <div class="category-bar">
        <span class="bar-label">規則種別</span>
        ${(s.group === "旧私用規則" ? PRIVATE_CATEGORIES : CATEGORIES).map((c) => `<label><input type="checkbox" name="category" value="${c}" ${s.categories.includes(c) ? "checked" : ""}>${catLabel(c)}</label>`).join("")}
      </div>
      <div class="search-box">
        <input id="q" type="search" value="${esc(s.q)}" placeholder="${placeholder}" aria-label="検索語">
        <button type="submit" aria-label="検索"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7"/><line x1="16" y1="16" x2="22" y2="22"/></svg>検索</button>
      </div>
    </form>
    ${s.view === "results" ? `
    <div class="results-layout">
      <aside class="filter-col" aria-label="絞り込み">
        <button type="button" class="filter-toggle" id="filter-toggle" aria-expanded="${s.showFilters ? "true" : "false"}">絞り込み ${s.showFilters ? "▲" : "▼"}</button>
        <div class="filter-body" ${s.showFilters ? "" : "hidden"}>
        <div class="field"><label for="field">分野</label>
          <select id="field"><option value="">すべて</option>${FIELDS.map((f) => `<option ${s.field === f ? "selected" : ""}>${f}</option>`).join("")}</select></div>
        <div class="field"><label>五十音（規則名の読み）</label>
          <div class="kana-row">
            <button type="button" class="kana-btn ${!s.kana ? "active" : ""}" data-kana="">すべて</button>
            ${KANA_ROWS.map((k) => `<button type="button" class="kana-btn ${s.kana === k ? "active" : ""}" data-kana="${k}">${k}</button>`).join("")}
          </div></div>
        <div class="field"><label for="sort">並び順</label>
          <select id="sort">
            <option value="number" ${s.sort === "number" ? "selected" : ""}>種別・規則番号順</option>
            <option value="promulgated" ${s.sort === "promulgated" ? "selected" : ""}>公布日の新しい順</option>
            <option value="kana" ${s.sort === "kana" ? "selected" : ""}>五十音順</option>
            <option value="updated" ${s.sort === "updated" ? "selected" : ""}>更新日の新しい順</option>
          </select></div>
        <button class="clear-link" type="button" id="clear-btn">検索条件をクリア</button>
        </div>
      </aside>
      <section aria-label="検索結果">
        <p class="result-meta">検索結果 ${list.length} 件</p>
        ${list.length ? `<ul class="result-list">
        ${list.map((r) => `
          <li class="result-item">
            <a class="rule-title" href="#/rule/${encodeURIComponent(r.id)}">${highlight(r.title, s.q)}${r.number ? `（${esc(formalNumber(r))}）` : ""}</a>
            <div class="result-meta-line">
              ${statusBadge(r.status)}
              <span>公布日 ${fmtDate(r.promulgated)}</span>
              <span>施行日 ${esc(enforcedText(r).replace(/ 施行$/, ""))}</span>
              ${r.field ? `<span>${esc(r.field)}</span>` : ""}
            </div>
            ${s.q && s.mode === "keyword" ? `<div class="result-snippet">${snippet(r.body, s.q)}</div>` : ""}
          </li>`).join("")}
        </ul>` : `<div class="empty">検索結果が見つかりませんでした。検索条件を変更して再度ご確認ください。</div>`}
      </section>
    </div>` : ""}
  </div>
  `;
  const form = document.getElementById("search-form");
  const apply = (toResults) => {
    searchState.q = document.getElementById("q").value.trim();
    searchState.mode = form.querySelector('input[name="mode"]:checked').value;
    const group = document.getElementById("status").value;
    if (group !== searchState.group) {
      searchState.group = group;
      searchState.categories = [...(group === "旧私用規則" ? PRIVATE_CATEGORIES : CATEGORIES)];
    } else {
      searchState.categories = [...form.querySelectorAll('input[name="category"]:checked')].map((x) => x.value);
    }
    const fieldEl = document.getElementById("field");
    if (fieldEl) searchState.field = fieldEl.value;
    const sortEl = document.getElementById("sort");
    if (sortEl) searchState.sort = sortEl.value;
    if (toResults) searchState.view = "results";
    renderSearch();
  };
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    {
      const ov = document.createElement("div");
      ov.className = "spinner-overlay";
      ov.innerHTML = `<div class="spinner"></div><p>読み込み中…</p>`;
      document.body.appendChild(ov);
      const wait = new Promise((r) => setTimeout(r, 450));
      try { await Promise.all([loadPromise || Promise.resolve(), wait]); } catch (_) { await wait; }
      ov.remove();
    }
    apply(true);
  });
  document.getElementById("status").addEventListener("change", (e) => {
    searchState.group = e.target.value;
    searchState.categories = [...(searchState.group === "旧私用規則" ? PRIVATE_CATEGORIES : CATEGORIES)];
    renderSearch();
  });
  const filterToggle = document.getElementById("filter-toggle");
  if (filterToggle) filterToggle.addEventListener("click", () => { searchState.showFilters = !searchState.showFilters; renderSearch(); });
  const clearBtn = document.getElementById("clear-btn");
  if (clearBtn) clearBtn.addEventListener("click", () => {
    searchState = { q: "", mode: "name", categories: [...CATEGORIES], field: "", group: "現行", kana: "", sort: "number", view: "form" };
    renderSearch();
  });
  app.querySelectorAll(".kana-btn").forEach((b) => b.addEventListener("click", () => { searchState.kana = b.dataset.kana; apply(false); }));
}

/* ---------- 本文表示 ---------- */
function renderBody(body, q) {
  const lines = String(body || "").split("\n");
  const toc = [];
  let html = "";
  let artIdx = 0;
  let pendingTitle = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const chapter = line.match(/^(第[〇零一二三四五六七八九十百]+章)\s*(.*)$/);
    const article = line.match(/^(第[〇零一二三四五六七八九十百]+条(?:の[〇零一二三四五六七八九十百]+)?)\s*(.*)$/);
    const heading = /^(前文|公布文|附則（.*）|附則|目次)$/.test(line);
    if (chapter) {
      const id = "sec-" + toc.length;
      toc.push({ id, label: line, chapter: true });
      html += `<h2 id="${id}">${esc(line)}</h2>`;
    } else if (heading) {
      const id = "sec-" + toc.length;
      toc.push({ id, label: line, chapter: true });
      html += `<h2 id="${id}">${esc(line)}</h2>`;
    } else if (/^（.+）$/.test(line)) {
      pendingTitle = line;
      html += `<p class="article-title">${highlight(line, q)}</p>`;
    } else if (article) {
      const id = "art-" + (++artIdx);
      toc.push({ id, label: article[1] + (pendingTitle ? pendingTitle : ""), chapter: false });
      pendingTitle = "";
      html += `<p class="article" id="${id}"><span class="article-label">${esc(article[1])}</span>${highlight(article[2], q)}</p>`;
    } else if (/^[〇零一二三四五六七八九十]+、/.test(line)) {
      html += `<p class="item">${highlight(line, q)}</p>`;
    } else if (/^\d+\s/.test(line) || /^[０-９]/.test(line)) {
      html += `<p class="para">${highlight(line.replace(/^([０-９]+)[ \u3000]*/, "$1\u3000"), q)}</p>`;
    } else {
      html += `<p>${highlight(line, q)}</p>`;
    }
  }
  return { html, toc };
}
function tocHtml(toc) {
  if (!toc.length) return "<p>目次はありません。</p>";
  let out = "", open = false;
  for (const t of toc) {
    if (t.chapter) {
      if (open) out += "</ul></details>";
      out += `<details class="toc-chapter" open><summary><a href="javascript:void(0)" data-target="${t.id}">${esc(t.label)}</a></summary><ul>`;
      open = true;
    } else {
      if (!open) { out += "<ul>"; open = true; }
      out += `<li class="article"><a href="javascript:void(0)" data-target="${t.id}">${esc(t.label)}</a></li>`;
    }
  }
  if (open) out += "</ul></details>";
  return out;
}
let detailTab = "body";
let lastDetailId = "";
function diffLines(oldBody, newBody) {
  const a = String(oldBody || "").split("\n").filter((l) => l.trim());
  const b = String(newBody || "").split("\n").filter((l) => l.trim());
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--)
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { out.push(["same", a[i]]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(["del", a[i]]); i++; }
    else { out.push(["add", b[j]]); j++; }
  }
  while (i < m) out.push(["del", a[i++]]);
  while (j < n) out.push(["add", b[j++]]);
  return out;
}

function charDiff(oldLine, newLine) {
  const a = [...oldLine], b = [...newLine];
  const m = a.length, n = b.length;
  if (m * n > 400000) return [esc(oldLine), esc(newLine)];
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--)
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  let oh = "", nh = "", i = 0, j = 0, ob = "", nb = "";
  const flush = () => {
    if (ob) oh += `<mark>${esc(ob)}</mark>`;
    if (nb) nh += `<mark>${esc(nb)}</mark>`;
    ob = ""; nb = "";
  };
  while (i < m && j < n) {
    if (a[i] === b[j]) { flush(); oh += esc(a[i]); nh += esc(b[j]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) ob += a[i++];
    else nb += b[j++];
  }
  while (i < m) ob += a[i++];
  while (j < n) nb += b[j++];
  flush();
  return [oh, nh];
}
function articleBlocks(body) {
  const lines = String(body || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const blocks = [];
  let cur = null;
  const artRe = /^(第[〇零一二三四五六七八九十百]+条(?:の[〇零一二三四五六七八九十百]+)?)/;
  const chapRe = /^(第[〇零一二三四五六七八九十百]+章|前文|公布文|附則)/;
  for (const line of lines) {
    const art = line.match(artRe);
    if (chapRe.test(line)) {
      cur = { key: "chap:" + line, chapter: true, lines: [line] };
      blocks.push(cur); cur = null;
    } else if (art) {
      // 直前の（条のタイトル）行があれば同じ枠に入れる
      const prev = blocks[blocks.length - 1];
      if (prev && prev.pendingTitle) { prev.key = art[1]; prev.pendingTitle = false; prev.lines.push(line); cur = prev; }
      else { cur = { key: art[1], lines: [line] }; blocks.push(cur); }
    } else if (/^（.+）$/.test(line)) {
      // 条文の下の（タイトル）は次の条のタイトル
      cur = { key: "title:" + line, pendingTitle: true, lines: [line] };
      blocks.push(cur); cur = null;
    } else if (cur) cur.lines.push(line);
    else { cur = { key: "text:" + line.slice(0, 20), lines: [line] }; blocks.push(cur); }
  }
  return blocks;
}
function compareTable(rule, older, newerBody, newerDate) {
  const oldBlocks = articleBlocks(older.body);
  const newBlocks = articleBlocks(newerBody);
  // 条番号などのキーで新旧の枠を対応付ける
  const pairs = [];
  const usedOld = new Set();
  const oldByKey = new Map();
  oldBlocks.forEach((b, i) => { if (!oldByKey.has(b.key)) oldByKey.set(b.key, []); oldByKey.get(b.key).push(i); });
  for (const nb of newBlocks) {
    const cand = (oldByKey.get(nb.key) || []).find((i) => !usedOld.has(i));
    if (cand !== undefined) { usedOld.add(cand); pairs.push({ old: oldBlocks[cand], neu: nb }); }
    else pairs.push({ old: null, neu: nb });
  }
  oldBlocks.forEach((b, i) => { if (!usedOld.has(i)) pairs.push({ old: b, neu: null }); });
  const blockHtml = (b, other, side) => {
    if (!b) {
      // 削除された条は「第○条　削除」と書く
      if (side === "new" && other && /^第[〇零一二三四五六七八九十百]+条/.test(other.key))
        return `<td class="cmp-change"><p>${esc(other.key)}　削除</p></td>`;
      return `<td class="cmp-empty"></td>`;
    }
    const same = other && b.lines.join("\n") === other.lines.join("\n");
    if (same) return `<td class="cmp-same">${b.lines.map((l) => `<p>${esc(l)}</p>`).join("")}</td>`;
    if (!other) return `<td class="cmp-change">${b.lines.map((l) => `<p><mark>${esc(l)}</mark></p>`).join("")}</td>`;
    const html = b.lines.map((l, i) => {
      const o = other.lines[i];
      if (o === undefined) return `<p><mark>${esc(l)}</mark></p>`;
      if (o === l) return `<p>${esc(l)}</p>`;
      const [oh, nh] = side === "new" ? charDiff(o, l) : charDiff(l, o);
      return `<p>${side === "new" ? nh : oh}</p>`;
    }).join("");
    return `<td class="cmp-change">${html}</td>`;
  };
  const shown = pairs.filter((pr) => {
    const a = pr.old ? pr.old.lines.join("\n") : null;
    const b = pr.neu ? pr.neu.lines.join("\n") : null;
    return a !== b;
  });
  const band = `${esc(formalNumber(rule))}／${esc(rule.title)}`;
  return `
  <div class="cmp-wrap">
    <table class="cmp-table">
      <thead>
        <tr><th>新<div class="cmp-date">（${newerDate ? fmtDate(newerDate) + " 施行" : "表示中の条文"}）</div></th>
            <th>旧<div class="cmp-date">（${older.enforced ? fmtDate(older.enforced) + " 施行" : "過去の条文"}）</div></th></tr>
        <tr><td class="cmp-band">${band}</td><td class="cmp-band">${band}</td></tr>
      </thead>
      <tbody>
      ${shown.length ? shown.map((pr) => `<tr>${blockHtml(pr.neu, pr.old, "new")}${blockHtml(pr.old, pr.neu, "old")}</tr>`).join("") : `<tr><td class="cmp-same" colspan="2">差分はありません。</td></tr>`}
      </tbody>
    </table>
  </div>
  <div class="cmp-bar">
    <button type="button" id="diff-prev">前の差分箇所▲</button>
    <button type="button" id="diff-next">次の差分箇所▼</button>
    <span class="spacer"></span>
    <button type="button" id="cmp-print">印刷</button>
  </div>`;
}
function renderDetail(id, versionIdx) {
  if (id !== lastDetailId) { detailTab = "body"; lastDetailId = id; }
  const rule = publicRules().find((r) => r.id === id) || rules.find((r) => r.id === id);
  if (!rule) {
    app.innerHTML = `<div class="empty" style="margin-top:40px">規則が見つかりませんでした。<br><a href="#/">検索画面へ戻る</a></div>`;
    return;
  }
  document.title = `${rule.title}｜AC-View 愛沢北斗例規集`;
  const versions = ruleVersions(rule);
  const isPast = versionIdx >= 0 && versionIdx < versions.length;
  const shownBody = isPast ? versions[versionIdx].body : rule.body;
  const { html, toc } = renderBody(shownBody, searchState.mode === "keyword" ? searchState.q : "");
  const sorted = filteredRules().length ? filteredRules() : publicRules();
  const idx = sorted.findIndex((r) => r.id === id);
  const prev = idx > 0 ? sorted[idx - 1] : null;
  const next = idx >= 0 && idx < sorted.length - 1 ? sorted[idx + 1] : null;
  const amendments = String(rule.amendments || "").split("\n").map((x) => x.trim()).filter(Boolean);
  // 条文比較: 表示中の版と、その直前の版（現行表示時は直近の過去版）
  let compareHtml = "";
  if (detailTab === "compare") {
    const newerBody = shownBody;
    const older = isPast ? (versionIdx > 0 ? versions[versionIdx - 1] : null)
      : (versions.length ? versions[versions.length - 1] : null);
    if (!older) compareHtml = `<p>比較できる過去の条文がありません。</p>`;
    else compareHtml = compareTable(rule, older, newerBody, isPast ? versions[versionIdx].enforced : rule.enforced);
  }
  let citeHtml = "";
  if (detailTab === "cite") {
    const citing = publicRules().filter((r) => r.id !== rule.id &&
      (String(r.basis || "").includes(rule.title) || String(r.body || "").includes(rule.title) ||
       (rule.number && String(r.basis || "").includes(rule.number))));
    citeHtml = citing.length
      ? `<ul class="result-list">${citing.map((r) => `<li class="result-item"><a class="rule-title" href="#/rule/${encodeURIComponent(r.id)}">${esc(r.title)}${r.number ? `（${esc(formalNumber(r))}）` : ""}</a></li>`).join("")}</ul>`
      : `<p>この規則を引用している規則はありません。</p>`;
  }
  const amendLines = String(rule.amendments || "").split("\n").filter(Boolean);
  const amendNumber = (line) => {
    const m = String(line || "").match(/^令和([〇零一二三四五六七八九十百]+)(細|布)([〇零一二三四五六七八九十百]+)/);
    return m ? `（令和${m[1]}年${m[2] === "細" ? "細則" : "布令"}第${m[3]}号）` : "";
  };
  const historyItems = [
    `<a class="history-item ${!isPast ? "current" : ""}" href="#/rule/${encodeURIComponent(rule.id)}"><span>${esc(enforcedText(rule))}</span>${rule.status !== "現行" ? "" : `<span class="star" title="現行施行">★</span>`}${amendLines.length ? `<div class="sub">${esc(amendNumber(amendLines[amendLines.length - 1]))}</div>` : `<div class="sub">（新規制定）</div>`}</a>`,
    ...versions.map((v, i) => ({ v, i })).reverse().map(({ v, i }) =>
      `<a class="history-item ${isPast && versionIdx === i ? "current" : ""}" href="#/rule/${encodeURIComponent(rule.id)}/v/${i}"><span>${v.enforced ? fmtDate(v.enforced) + " 施行" : "過去の条文"}</span>${i === 0 ? `<div class="sub">（新規制定）</div>` : amendLines[i - 1] ? `<div class="sub">${esc(amendNumber(amendLines[i - 1]))}</div>` : ""}</a>`)
  ].join("");
  app.innerHTML = `
  <section class="detail-band">
    <div class="detail-band-top">
            <h1>${esc(rule.title)}${rule.number ? `（${esc(formalNumber(rule))}）` : ""}</h1>
      <span class="badge cat">${esc(catLabel(rule.category))}</span>
      ${statusBadge(rule.status)}
      ${versions.length ? `<span class="badge">過去の条文あり</span>` : ""}
    </div>
    <details>
      <summary>規則詳細</summary>
      <table class="meta-table">
        <tr><th>規則番号</th><td>${esc(rule.number || "―")}</td><th>種別／分野</th><td>${esc(rule.category)}／${esc(rule.field || "―")}</td></tr>
        <tr><th>公布日</th><td>${fmtDate(rule.promulgated)}</td><th>施行日</th><td>${fmtDate(rule.enforced)}</td></tr>
        ${rule.abolished ? `<tr><th>廃止日</th><td colspan="3">${fmtDate(rule.abolished)}</td></tr>` : ""}
        ${rule.basis ? `<tr><th>根拠規定</th><td colspan="3">${esc(rule.basis)}</td></tr>` : ""}
        ${rule.amendments ? `<tr><th>改正履歴</th><td colspan="3">${esc(rule.amendments).replace(/\n/g, "<br>")}</td></tr>` : ""}
        <tr><th>最終更新</th><td colspan="3">${fmtDate(rule.updatedAt)}</td></tr>
      </table>
    </details>
  </section>
  <div class="detail-layout">
    <aside class="toc toc-col">
      <div class="side-history">
        <div class="side-head">規則改正履歴</div>
        ${historyItems}
      </div>
      <div class="side-toc">
        <div class="side-head">目次</div>
        ${tocHtml(toc)}
      </div>
    </aside>
    <div class="body-col">
      <div class="version-info">
        <a href="javascript:void(0)" id="history-link">← 規則改正履歴</a>
        <div id="history-panel" hidden><div class="history-head"><a href="javascript:void(0)" id="history-close">← 戻る</a>　規則改正履歴</div>${historyItems}</div>
        <div class="version-date">${isPast ? fmtDate(versions[versionIdx].enforced) + " 施行" : esc(enforcedText(rule))}${!isPast && rule.status === "現行" ? "　★ 現行施行" : ""}</div>
        ${isPast && versions[versionIdx].label && versions[versionIdx].label !== versions[versionIdx].title ? `<div class="version-sub">${esc(versions[versionIdx].label)}</div>` : ""}
        ${!isPast && rule.amendments ? `<div class="version-sub">${esc(amendmentLabel(String(rule.amendments).split("\n").filter(Boolean).pop() || ""))}</div>` : ""}
      </div>
      <div class="mobile-bar">
        <button type="button" id="toc-btn">目次</button>
        <select id="tab-select" aria-label="表示切替">
          <option value="body" ${detailTab === "body" ? "selected" : ""}>条文</option>
          <option value="compare" ${detailTab === "compare" ? "selected" : ""} ${versions.length ? "" : "disabled"}>条文比較</option>
          <option value="cite" ${detailTab === "cite" ? "selected" : ""}>引用元</option>
        </select>
      </div>
      <div id="toc-panel" hidden><div class="history-head">目次</div>${tocHtml(toc)}<button type="button" id="toc-close">完了</button></div>
      <div class="segment">
        <button type="button" data-tab="body" class="${detailTab === "body" ? "active" : ""}">条文</button>
        <button type="button" data-tab="compare" class="${detailTab === "compare" ? "active" : ""}" ${versions.length ? "" : "disabled"}>条文比較</button>
        <button type="button" data-tab="cite" class="${detailTab === "cite" ? "active" : ""}">引用元</button>
      </div>
      ${shownBody.includes("■") ? `<div class="notice">個人情報保護のため、一部黒塗りをしております。</div>` : ""}
      ${isPast ? `<div class="notice point-in-time">時点　${versions[versionIdx].enforced ? fmtDate(versions[versionIdx].enforced) : "過去の条文"}（過去の条文を表示しています。現行の条文は「規則改正履歴」から選べます）</div>` : ""}
      ${detailTab === "body" ? `<article class="body-text">${rule.number ? `<div class="body-number">${esc(formalNumber(rule))}</div>` : ""}<div class="body-title">${esc(isPast && versions[versionIdx].title ? versions[versionIdx].title : rule.title)}</div>${html || "<p>本文は未登録です。</p>"}</article>`
        : detailTab === "compare" ? compareHtml : citeHtml}
      <div class="detail-bottombar">
        <a class="spacer" href="#/">← 検索結果へ</a>
        <button id="copy-link" type="button">リンクをコピー</button>
        <button id="print-btn" type="button">印刷</button>
      </div>
    </div>
  </div>`;
  document.getElementById("print-btn").addEventListener("click", () => window.print());
  const tocBtn = document.getElementById("toc-btn");
  if (tocBtn) tocBtn.addEventListener("click", () => {
    const d = document.getElementById("toc-panel");
    if (d) d.hidden = !d.hidden;
    const tc = document.getElementById("toc-close");
    if (tc) tc.addEventListener("click", () => { d.hidden = true; });
  });
  const tabSelect = document.getElementById("tab-select");
  if (tabSelect) tabSelect.addEventListener("change", () => { detailTab = tabSelect.value; renderDetail(id, versionIdx); });
  const hl = document.getElementById("history-link");
  if (hl) hl.addEventListener("click", () => {
    const d = document.getElementById("history-panel");
    if (d) d.hidden = !d.hidden;
    const hc = document.getElementById("history-close");
    if (hc) hc.addEventListener("click", () => { d.hidden = true; });
  });
  if (window.matchMedia("(max-width: 760px)").matches) {
    app.querySelectorAll(".toc-section").forEach((d) => d.removeAttribute("open"));
  }
  const diffEls = [...app.querySelectorAll(".cmp-change")];
  let diffPos = -1;
  const jumpDiff = (dir) => {
    if (!diffEls.length) return;
    diffPos = Math.min(diffEls.length - 1, Math.max(0, diffPos + dir));
    diffEls[diffPos].scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const dp = document.getElementById("diff-prev"), dn = document.getElementById("diff-next");
  if (dp) dp.addEventListener("click", () => jumpDiff(-1));
  if (dn) dn.addEventListener("click", () => jumpDiff(1));
  const cp = document.getElementById("cmp-print");
  if (cp) cp.addEventListener("click", () => window.print());
  // 目次の現在位置ハイライト
  const tocLinks = [...app.querySelectorAll("[data-target]")];
  if ("IntersectionObserver" in window && tocLinks.length) {
    const obs = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (en.isIntersecting) {
          tocLinks.forEach((a) => a.classList.toggle("active", a.dataset.target === en.target.id));
        }
      });
    }, { rootMargin: "-80px 0px -70% 0px" });
    tocLinks.forEach((a) => { const el = document.getElementById(a.dataset.target); if (el) obs.observe(el); });
  }
  app.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => {
    detailTab = b.dataset.tab;
    renderDetail(id, versionIdx);
  }));
  document.getElementById("copy-link").addEventListener("click", async (e) => {
    try { await navigator.clipboard.writeText(location.href); e.target.textContent = "コピーしました"; }
    catch (_) { e.target.textContent = location.href; }
  });
  app.querySelectorAll("[data-target]").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    const panel = document.getElementById("toc-panel");
    if (panel) panel.hidden = true;
    const el = document.getElementById(a.dataset.target);
    if (el) setTimeout(() => el.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }));
}

function renderHelp() {
  document.title = "使い方｜AC-View 愛沢北斗例規集";
  app.innerHTML = `<div class="search-wrap help-page">
    <h1>AC-Viewの使い方</h1>
    <h2>規則を探す</h2>
    <p>トップ画面で、現行規則・未施行規則・廃止規則・旧私用規則を選び、規則名・キーワード・規則番号のいずれかで検索できます。規則番号は「令和八細十二」のような略式でも「令和八年細則第十二号」の正式表記でも検索できます。規則種別のチェックで対象を絞れます。</p>
    <h2>検索結果を絞り込む</h2>
    <p>検索結果画面の「絞り込み」ボタンから、分野・五十音・並び順で絞り込めます。条件を変えたら、もう一度「検索」を押してください。</p>
    <h2>条文を読む</h2>
    <p>規則名を押すと条文が表示されます。「目次」から章・条へ飛べます。条文／条文比較／引用元を切り替えられます。</p>
    <h2>改正履歴と過去の条文</h2>
    <p>「規則改正履歴」には施行日と、その下に改正した規則の番号（新規制定の場合は（新規制定））が表示されます。過去の施行日を選ぶと、その時点の条文が表示されます。★は現行施行の版に付きます。</p>
    <h2>条文比較</h2>
    <p>表示中の版と、その直前の版の違いだけが表示されます。変わった文字には黄色のマーカーが付きます。「前の差分箇所」「次の差分箇所」で移動できます。</p>
    <h2>引用元</h2>
    <p>その規則を引用している他の規則が表示されます。</p>
    <h2>旧私用規則について</h2>
    <p>高等学校私用規則とその細則・布告・規定書は「旧私用規則」にまとめてあります。規定書など黒塗りのある規則には、個人情報保護のため一部黒塗りをしております。</p>
  </div>`;
  window.scrollTo(0,0);
}
/* ---------- 管理者画面 ---------- */
function adminToken() { return sessionStorage.getItem(TOKEN_KEY) || ""; }
function modeNotice() {
  if (API_URL) return `<div class="notice ok">GAS連携モードです。保存した規則は公開サイトに反映されます。管理者トークンはこのタブ内（sessionStorage）にのみ保持します。</div>`;
  return `<div class="notice">ローカルモードです（config.js の apiUrl が未設定）。ここでの追加・編集は<b>このブラウザ内だけ</b>に保存され、公開サイトの訪問者には共有されません。公開運用する場合は README.md の手順で GAS を連携してください。バックアップとして JSON エクスポートもご利用ください。</div>`;
}
async function renderAdmin(message) {
  if (!message && flashMessage) { message = flashMessage; flashMessage = ""; }
  document.title = "管理者画面｜AC-View";
  if (API_URL && !adminToken()) {
    app.innerHTML = `
    <section class="panel" style="max-width:520px;margin:0 auto">
      <h2>管理者ログイン</h2>
      ${message ? `<div class="notice error">${esc(message)}</div>` : ""}
      <form id="login-form">
        <div class="field"><label for="token">管理者トークン</label>
          <input id="token" type="password" autocomplete="current-password" required>
          <p class="hint">GAS のスクリプトプロパティ ADMIN_TOKEN に設定した値です。</p></div>
        <div class="search-actions"><button class="btn" type="submit">ログイン</button>
        <a class="btn secondary" href="#/">検索画面へ</a></div>
      </form>
    </section>`;
    document.getElementById("login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      sessionStorage.setItem(TOKEN_KEY, document.getElementById("token").value.trim());
      try { await loadRules(true); renderAdmin(); }
      catch (err) { sessionStorage.removeItem(TOKEN_KEY); renderAdmin("ログインできませんでした：" + err.message); }
    });
    return;
  }
  if (API_URL) {
    try { await loadRules(true); }
    catch (e) {
      if (String(e.message).includes("トークン")) { sessionStorage.removeItem(TOKEN_KEY); return renderAdmin("管理者トークンが正しくありません。再度ログインしてください。"); }
    }
  }
  const list = [...rules].sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  app.innerHTML = `
  <section class="panel">
    <h2>管理者画面 ― 規則の管理</h2>
    ${modeNotice()}
    ${message ? `<div class="notice ok">${esc(message)}</div>` : ""}
    <div class="toolbar">
      <a class="btn" href="#/admin/new">＋ 新しい規則を追加</a>
      <button class="btn secondary" id="export-btn" type="button">JSONエクスポート（バックアップ）</button>
      <label class="btn secondary" for="import-file" style="cursor:pointer">JSONインポート</label>
      <input id="import-file" type="file" accept="application/json" hidden>
      <span id="import-status" class="hint" role="status"></span>
      ${API_URL ? `<button class="btn secondary" id="logout-btn" type="button">ログアウト</button>` : `<button class="btn secondary" id="reset-btn" type="button">初期データ（自律憲章のみ）に戻す</button>`}
    </div>
    <p class="result-meta">登録 ${list.length} 件（下書き含む）</p>
    <table class="admin-list">
      <thead><tr><th>規則名</th><th>番号</th><th>状態</th><th>更新日</th><th>操作</th></tr></thead>
      <tbody>
      ${list.map((r) => `<tr>
        <td><b>${esc(r.title)}</b><div class="rule-sub">${esc(r.category)}／${esc(r.field || "")}</div></td>
        <td>${esc(r.number || "―")}</td>
        <td>${statusBadge(r.status)}</td>
        <td>${fmtDate(r.updatedAt)}</td>
        <td style="white-space:nowrap">
          <a class="btn secondary small" href="#/rule/${encodeURIComponent(r.id)}">表示</a>
          <a class="btn secondary small" href="#/admin/edit/${encodeURIComponent(r.id)}">編集</a>
          <button class="btn danger small" data-delete="${esc(r.id)}" type="button">削除</button>
        </td></tr>`).join("")}
      </tbody>
    </table>
  </section>`;
  document.getElementById("export-btn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(rules, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "ac-view-rules-" + new Date().toISOString().slice(0, 10) + ".json";
    a.click();
    URL.revokeObjectURL(a.href);
  });
  document.getElementById("import-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    const status = document.getElementById("import-status");
    if (!file) return;
    try {
      if (status) status.textContent = "インポートしています…";
      const imported = JSON.parse(await file.text());
      if (!Array.isArray(imported)) throw new Error("JSON配列ではありません");
      // 確認ダイアログは出さない（ファイル選択をもって実行。同じIDの規則は上書き）
      for (const r of imported) await saveRule(r, true);
      await loadRules(true);
      renderAdmin(imported.length + " 件をインポートしました。");
    } catch (err) {
      if (status) status.textContent = "インポートに失敗しました：" + err.message;
    } finally { e.target.value = ""; }
  });
  const logout = document.getElementById("logout-btn");
  if (logout) logout.addEventListener("click", async () => {
    sessionStorage.removeItem(TOKEN_KEY);
    await loadRules(false);
    location.hash = "#/";
  });
  const reset = document.getElementById("reset-btn");
  if (reset) reset.addEventListener("click", () => {
    if (!confirm("このブラウザ内のデータを初期状態（自律憲章のみ）に戻します。よろしいですか？")) return;
    rules = seedRules(); saveLocal(); renderAdmin("初期データに戻しました。");
  });
  app.querySelectorAll("[data-delete]").forEach((b) => b.addEventListener("click", async () => {
    const target = rules.find((r) => r.id === b.dataset.delete);
    try {
      if (API_URL) await apiPost({ action: "delete", token: adminToken(), id: b.dataset.delete });
      rules = rules.filter((r) => r.id !== b.dataset.delete);
      if (!API_URL) saveLocal();
      renderAdmin("削除しました。");
    } catch (err) { alert("削除に失敗しました：" + err.message); }
  }));
}

async function saveRule(rule, skipReload) {
  rule.category = normalizeCategory(rule.category);
  rule.updatedAt = new Date().toISOString().slice(0, 10);
  if (API_URL) {
    await apiPost({ action: "upsert", token: adminToken(), rule });
  } else {
    const i = rules.findIndex((r) => r.id === rule.id);
    if (i >= 0) rules[i] = rule; else rules.push(rule);
    saveLocal();
  }
  if (!skipReload) await loadRules(true);
}

function slugify(title, number) {
  const base = (number || title || "rule").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return (base || "rule") + "-" + Date.now().toString(36);
}
function renderForm(id) {
  if (API_URL && !adminToken()) { renderAdmin(); return; }
  const existing = id ? rules.find((r) => r.id === id) : null;
  if (id && !existing) { app.innerHTML = `<div class="empty">編集対象が見つかりません。<a href="#/admin">管理者画面へ</a></div>`; return; }
  const r = existing || { id: "", title: "", reading: "", category: "細則", field: "憲章・規則規律", number: "", promulgated: "", enforced: "", abolished: "", status: "現行", importance: "", basis: "", amendments: "", body: "" };
  document.title = (existing ? "規則の編集" : "規則の追加") + "｜AC-View 管理者";
  const opt = (list, val) => list.map((x) => `<option ${x === val ? "selected" : ""}>${x}</option>`).join("");
  app.innerHTML = `
  <section class="panel">
    <h2>${existing ? "規則の編集" : "新しい規則の追加"}</h2>
    ${modeNotice()}
    <form id="rule-form">
      <div class="form-grid">
        <div class="field"><label for="f-title">規則名 *</label>
          <input id="f-title" required value="${esc(r.title)}" placeholder="例：絶交に関する細則"></div>
        <div class="field"><label for="f-reading">読み（ひらがな・五十音索引用）</label>
          <input id="f-reading" value="${esc(r.reading)}" placeholder="例：ぜっこうにかんするさいそく"></div>
        <div class="field"><label for="f-category">種別 *</label>
          <select id="f-category">${opt([...CATEGORIES, ...PRIVATE_CATEGORIES], r.category)}</select></div>
        <div class="field"><label for="f-field">分野</label>
          <select id="f-field">${opt(FIELDS, r.field)}</select></div>
        <div class="field"><label for="f-number">規則番号</label>
          <input id="f-number" value="${esc(r.number)}" placeholder="例：令和八細十二 ／ 令和八布二">
          <p class="hint">細則は「令和八細○○」、布令は「令和八布○○」の形式を想定しています。</p></div>
        <div class="field"><label for="f-status">状態</label>
          <select id="f-status">${opt(STATUSES, r.status)}</select>
          <p class="hint">「下書き」は公開画面に表示されません。</p></div>
        <div class="field"><label for="f-promulgated">公布日</label>
          <input id="f-promulgated" type="date" value="${esc(r.promulgated)}"></div>
        <div class="field"><label for="f-enforced">施行日</label>
          <input id="f-enforced" type="date" value="${esc(r.enforced)}"></div>
        <div class="field"><label for="f-abolished">廃止日（廃止の場合）</label>
          <input id="f-abolished" type="date" value="${esc(r.abolished)}"></div>
        <div class="field"><label for="f-importance">重要度記号</label>
          <select id="f-importance">
            <option value="" ${!r.importance ? "selected" : ""}>（なし）</option>
            ${["◉", "●", "○"].map((x) => `<option ${r.importance === x ? "selected" : ""}>${x}</option>`).join("")}
          </select><p class="hint">全集の凡例（◉重要／●／○）に対応します。</p></div>
        <div class="field"><label for="f-id">ID（URL用・任意）</label>
          <input id="f-id" value="${esc(r.id)}" ${existing ? "readonly" : ""} placeholder="例：reiwa8-sai12（空欄なら自動生成）" pattern="[a-z0-9][a-z0-9-]*">
          <p class="hint">半角小文字・数字・ハイフンのみ。登録後は変更できません。</p></div>
        <div class="field full"><label for="f-basis">根拠規定</label>
          <input id="f-basis" value="${esc(r.basis)}" placeholder="例：自律憲章第十九条第二項"></div>
        <div class="field full"><label for="f-amendments">改正履歴（1行に1件）</label>
          <textarea id="f-amendments" rows="3" placeholder="例：令和八年○月○日 一部改正（令和八細○○）">${esc(r.amendments)}</textarea></div>
        <div class="field full"><label for="f-versions">過去の条文（歴代条文・JSON）</label>
          <textarea id="f-versions" rows="4" placeholder='[{"enforced":"2026-01-20","note":"制定時","body":"第一条 …"}]'>${esc(JSON.stringify(ruleVersions(r), null, 1))}</textarea>
          <p class="hint">施行日（enforced）・注記（note）・本文（body）の配列です。本文を変更して保存すると、変更前の条文が自動でここに追加されます。</p></div>
        <div class="field full"><label for="f-body">本文 *</label>
          <textarea id="f-body" rows="22" required placeholder="第一章 総則&#10;第一条 この細則は、…&#10;２ 前項の…&#10;&#10;第二条 …">${esc(r.body)}</textarea>
          <p class="hint">書き方：「第○章 ○○」の行が見出し、「第○条 …」の行が条文として目次に載ります。項は「２ …」のように行頭に数字を置いてください。空行は段落の区切りになります。</p></div>
      </div>
      <div class="search-actions">
        <button class="btn" type="submit">保存する</button>
        <button class="btn secondary" type="button" id="preview-btn">プレビュー</button>
        <a class="btn secondary" href="#/admin">キャンセル</a>
      </div>
      <div id="form-message" style="margin-top:14px"></div>
    </form>
    <div id="preview"></div>
  </section>`;
  const collect = () => ({
    id: r.id || document.getElementById("f-id").value.trim() || slugify(document.getElementById("f-title").value, document.getElementById("f-number").value),
    title: document.getElementById("f-title").value.trim(),
    reading: document.getElementById("f-reading").value.trim(),
    category: document.getElementById("f-category").value,
    field: document.getElementById("f-field").value,
    number: document.getElementById("f-number").value.trim(),
    status: document.getElementById("f-status").value,
    promulgated: document.getElementById("f-promulgated").value,
    enforced: document.getElementById("f-enforced").value,
    abolished: document.getElementById("f-abolished").value,
    importance: "",
    basis: document.getElementById("f-basis").value.trim(),
    amendments: document.getElementById("f-amendments").value.trim(),
    body: document.getElementById("f-body").value.trim(),
    versions: (() => { try { const v = JSON.parse(document.getElementById("f-versions").value || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return ruleVersions(r); } })()
  });
  document.getElementById("preview-btn").addEventListener("click", () => {
    const rule = collect();
    const { html } = renderBody(rule.body, "");
    document.getElementById("preview").innerHTML = `<h3 style="color:var(--navy)">${esc(rule.title)}（プレビュー）</h3><article class="body-text">${html}</article>`;
    document.getElementById("preview").scrollIntoView({ behavior: "smooth" });
  });
  document.getElementById("rule-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const rule = collect();
    const dup = rules.find((x) => x.id !== rule.id && rule.number && x.number === rule.number);
    if (dup && !confirm(`規則番号「${rule.number}」は「${dup.title}」でも使われています。このまま保存しますか？`)) return;
    if (existing && existing.body && existing.body !== rule.body &&
        !rule.versions.some((v) => v.body === existing.body)) {
      rule.versions = [...rule.versions, { enforced: existing.enforced || "", note: "改正前（" + (existing.updatedAt || "") + " 時点）", body: existing.body }];
    }
    const msg = document.getElementById("form-message");
    msg.innerHTML = `<div class="notice">保存しています…</div>`;
    try {
      await saveRule(rule);
      flashMessage = `「${rule.title}」を保存しました。`;
      if (location.hash === "#/admin") renderAdmin();
      else location.hash = "#/admin";
    } catch (err) {
      msg.innerHTML = `<div class="notice error">保存に失敗しました：${esc(err.message)}</div>`;
    }
  });
}

/* ---------- init ---------- */
function setHeaderH(){const h=document.querySelector(".site-header");if(h)document.documentElement.style.setProperty("--header-h",h.offsetHeight+"px");}
window.addEventListener("resize",setHeaderH);
(async function init() { setHeaderH();
  const note = document.getElementById("mode-note");
  if (note) note.textContent = API_URL ? "" : "現在ローカルモードで表示しています（データはこのブラウザ内に保存されます）。";
  rules = seedRules().map((r) => ({ ...r, category: normalizeCategory(r.category) }));
  route();
  loadPromise = loadRules(false).catch((e) => { loaded = true; });
  loadPromise.then(() => {
    const noteEl = app.querySelector(".loading-note");
    if (noteEl) noteEl.remove();
  });
})();
