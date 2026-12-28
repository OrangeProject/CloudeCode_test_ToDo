"use strict";

// ToDoリスト：タスクはサーバー（PHP + PostgreSQL）に保存し、表示の設定はブラウザ（localStorage）に保存する
// APIの場所は、このスクリプトと同じフォルダーの api.php（テスト用の /__test/ から読み込むとテスト用DBになる）
const API_URL = new URL("api.php", document.currentScript.src).href;
const PREFS_KEY = "my-todo-prefs";
const RETRY_MS = 10 * 1000;

// 優先度は「高」(1) と「設定なし」(4) の2択。以前の「中」(2) は高、「低」(3) は設定なしとして読み込む
const PRIORITY_HIGH = 1;
const PRIORITY_NONE = 4;
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
const VIEWS = {
  today: { title: "今日", sub: "期限が今日までのタスク" },
  upcoming: { title: "予定", sub: "期限が設定されたタスク" },
  important: { title: "重要", sub: "優先度が「高」のタスク" },
  all: { title: "すべて", sub: "すべてのタスク" },
};
const THEMES = { auto: "テーマ：自動", light: "テーマ：ライト", dark: "テーマ：ダーク" };

const ICON = {
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
  flag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>',
  edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>',
  trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  done: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l3 3 5-6"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
};

const $ = (id) => document.getElementById(id);
const form = $("todo-form");
const titleInput = $("title-input");
const detailInput = $("detail-input");
const listArea = $("list-area");
const viewTitle = $("view-title");
const viewSub = $("view-sub");
const searchInput = $("search");
const sortSelect = $("sort");
const navButtons = document.querySelectorAll(".nav button");
const toast = $("toast");
const toastMsg = $("toast-msg");
const toastUndo = $("toast-undo");
const themeLabel = $("theme-label");
const importInput = $("import-input");
const syncEl = $("sync-status");
const todayDate = $("today-date");
const themeColorMeta = document.querySelector('meta[name="theme-color"]');

let todos = [];
let prefs = loadPrefs();
let search = "";
let editingId = null;
let toastTimer = null;

let loadState = "loading"; // loading（読み込み中）/ ok / error（最初の読み込みに失敗）
let synced = new Map(); // サーバーに保存済みの内容（id → JSON文字列）。差分だけを送るために使う
let syncing = null; // 送信中の Promise
let dirty = false; // まだ送っていない変更があるか
let retryTimer = null;
let syncStatus = "loading";

/* ===== データの読み替え ===== */

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

// サーバー側のチェック（server/todos.php）と同じ条件
function isValidDue(s) {
  if (typeof s !== "string") return false;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/);
  if (!m) return false;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  if (d.getFullYear() !== +m[1] || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) return false;
  return m[4] === undefined || (+m[4] < 24 && +m[5] < 60);
}

const toMillis = (v) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : null;
};

// 以前の形式（text のみ、優先度4段階など）やバックアップファイルのデータも読めるように変換する
function normalize(t, i = 0) {
  if (!t || typeof t !== "object") return null;
  const title = String(t.title ?? t.text ?? "").slice(0, 100).trim();
  if (!title) return null;
  const p = Number(t.priority);
  return {
    id: ID_RE.test(String(t.id ?? "")) ? String(t.id) : newId(),
    title,
    detail: String(t.detail ?? "").slice(0, 1000),
    due: isValidDue(t.due) ? t.due : "",
    priority: p === 1 || p === 2 ? PRIORITY_HIGH : PRIORITY_NONE,
    done: !!t.done,
    createdAt: toMillis(t.createdAt) || i,
    completedAt: toMillis(t.completedAt) || null,
  };
}

/* ===== サーバーとのやり取り ===== */

async function api(method, body) {
  const res = await fetch(API_URL, {
    method,
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json", "X-Requested-With": "todo-app" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // JSONでない応答（サーバーの設定ミスなど）
  }
  if (!res.ok || !data) throw new Error(data?.error || `サーバーエラー（${res.status}）`);
  return data;
}

function setSyncStatus(state, message = "") {
  syncStatus = state;
  const labels = { loading: "読み込み中…", saving: "保存中…", ok: "サーバーに保存済み", error: message || "保存できませんでした" };
  syncEl.textContent = labels[state];
  syncEl.dataset.state = state;
}

// サーバーから一覧を読み込む。quiet=true は定期的な読み直し（失敗しても表示中のデータは残す）
async function loadFromServer({ quiet = false } = {}) {
  try {
    const data = await api("GET");
    if (quiet && !canRefresh()) return; // 読み込み中に操作が始まったら、その操作を優先する
    todos = (data.todos || []).map(normalize).filter(Boolean);
    synced = new Map(todos.map((t) => [t.id, JSON.stringify(t)]));
    loadState = "ok";
    setSyncStatus("ok");
  } catch (e) {
    if (!quiet) loadState = "error";
    setSyncStatus("error", "サーバーに接続できません");
  }
  render();
}

// 変更を保存する。前回保存した内容との差分（追加・変更・削除）をまとめて送る
function save() {
  dirty = true;
  if (!syncing) syncing = runSync();
  return syncing;
}

async function runSync() {
  clearTimeout(retryTimer);
  const hadError = syncStatus === "error";
  setSyncStatus("saving");
  try {
    while (dirty) {
      dirty = false;
      const current = new Map(todos.map((t) => [t.id, JSON.stringify(t)]));
      const upserts = [];
      for (const [id, json] of current) {
        if (synced.get(id) !== json) upserts.push(JSON.parse(json));
      }
      const deletes = [...synced.keys()].filter((id) => !current.has(id));
      if (!upserts.length && !deletes.length) continue;
      await api("POST", { upserts, deletes });
      for (const t of upserts) synced.set(t.id, JSON.stringify(t));
      for (const id of deletes) synced.delete(id);
    }
    setSyncStatus("ok");
  } catch (e) {
    dirty = true;
    setSyncStatus("error", "保存できませんでした（自動で再試行します）");
    if (!hadError) showToast(`保存できませんでした：${e.message}`);
    retryTimer = setTimeout(save, RETRY_MS);
  } finally {
    syncing = null;
  }
}

// 他の機器での変更を取り込んでよい状態か（操作中・保存待ち・「元に戻す」表示中は読み直さない）
function canRefresh() {
  return loadState !== "loading" && !syncing && !dirty && editingId === null && toast.hidden &&
    !listArea.contains(document.activeElement);
}

function loadPrefs() {
  const defaults = { view: "all", sort: "due", theme: "auto", showDone: false };
  try {
    const p = { ...defaults, ...JSON.parse(localStorage.getItem(PREFS_KEY)) };
    if (!VIEWS[p.view]) p.view = defaults.view;
    if (!THEMES[p.theme]) p.theme = defaults.theme;
    return p;
  } catch {
    return defaults;
  }
}

function savePrefs() {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
}

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

/* ===== 日付の処理 ===== */
// 期限は "YYYY-MM-DD"（日付のみ）または "YYYY-MM-DDTHH:mm"（日時）で保存する

const pad = (n) => String(n).padStart(2, "0");
const toDateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => toDateStr(new Date());
const parseDate = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (s, n) => {
  const d = parseDate(s);
  d.setDate(d.getDate() + n);
  return toDateStr(d);
};
const dueDate = (t) => t.due.slice(0, 10);
const dueTime = (t) => t.due.slice(11, 16);

function nextMonday() {
  const d = new Date();
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
  return toDateStr(d);
}

function combineDue(date, time) {
  if (!date && !time) return "";
  if (!date) date = today(); // 時刻だけ入れた場合は今日
  return time ? `${date}T${time}` : date;
}

function isOverdue(t) {
  if (!t.due || t.done) return false;
  const d = dueDate(t);
  const td = today();
  if (d < td) return true;
  return d === td && !!dueTime(t) && new Date(t.due) < new Date();
}

function fullDate(s) {
  const d = parseDate(s);
  const md = `${d.getMonth() + 1}月${d.getDate()}日(${WEEK[d.getDay()]})`;
  return d.getFullYear() === new Date().getFullYear() ? md : `${d.getFullYear()}年${md}`;
}

function dayLabel(s) {
  const td = today();
  if (s === td) return "今日";
  if (s === addDays(td, 1)) return "明日";
  if (s === addDays(td, -1)) return "昨日";
  return fullDate(s);
}

const dueLabel = (t) => dayLabel(dueDate(t)) + (dueTime(t) ? ` ${dueTime(t)}` : "");

function dueClass(t) {
  if (t.done) return "";
  if (isOverdue(t)) return "overdue";
  const d = dueDate(t);
  if (d === today()) return "today";
  if (d === addDays(today(), 1)) return "tomorrow";
  return "";
}

const isToday = (ms) => !!ms && toDateStr(new Date(ms)) === today();

/* ===== 絞り込み・並べ替え・グループ分け ===== */

function inView(t, view) {
  switch (view) {
    case "today":
      if (t.done) return (t.due && dueDate(t) === today()) || isToday(t.completedAt);
      return !!t.due && dueDate(t) <= today();
    case "upcoming":
      return !!t.due;
    case "important":
      return t.priority === PRIORITY_HIGH;
    default:
      return true;
  }
}

function matches(t, q) {
  return (t.title + "\n" + t.detail).toLowerCase().includes(q.toLowerCase());
}

const dueKey = (t) => (t.due ? `${dueDate(t)}T${dueTime(t) || "99:99"}` : "9999-99-99");

function compare(a, b) {
  if (prefs.sort === "priority") {
    return a.priority - b.priority || dueKey(a).localeCompare(dueKey(b)) || a.createdAt - b.createdAt;
  }
  if (prefs.sort === "created") return a.createdAt - b.createdAt;
  return dueKey(a).localeCompare(dueKey(b)) || a.priority - b.priority || a.createdAt - b.createdAt;
}

function groupTasks(tasks, view) {
  if (search || view === "important") return [{ title: null, tasks }];

  const td = today();
  const tm = addDays(td, 1);
  const groups = new Map();
  const put = (key, title, t, cls = "") => {
    if (!groups.has(key)) groups.set(key, { title, cls, tasks: [] });
    groups.get(key).tasks.push(t);
  };

  for (const t of tasks) {
    if (!t.due) {
      put("~", "期限なし", t);
      continue;
    }
    const d = dueDate(t);
    if (d < td) put("0", "期限切れ", t, "overdue");
    else if (view === "upcoming") {
      const title = d === td ? `今日　${fullDate(d)}` : d === tm ? `明日　${fullDate(d)}` : fullDate(d);
      put(d, title, t);
    } else if (d === td) put("1", "今日", t);
    else if (d === tm) put("2", "明日", t);
    else put("3", "今後", t);
  }

  return [...groups.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((e) => e[1]);
}

/* ===== 描画 ===== */

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function render() {
  const view = prefs.view;

  navButtons.forEach((b) => b.classList.toggle("active", !search && b.dataset.view === view));
  for (const v of Object.keys(VIEWS)) {
    const badge = document.querySelector(`[data-count="${v}"]`);
    const n = todos.filter((t) => !t.done && inView(t, v)).length;
    badge.textContent = n || "";
    if (v === "today") badge.classList.toggle("alert", todos.some(isOverdue));
  }

  if (search) {
    viewTitle.textContent = "検索結果";
    viewSub.textContent = `「${search}」を含むタスク`;
  } else {
    viewTitle.textContent = VIEWS[view].title;
    viewSub.textContent = VIEWS[view].sub;
  }
  const now = new Date();
  todayDate.textContent = `${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())} (${WEEK[now.getDay()]})`;

  const scope = todos.filter((t) => (search ? matches(t, search) : inView(t, view)));
  const active = scope.filter((t) => !t.done).sort(compare);
  const done = scope.filter((t) => t.done).sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));

  listArea.innerHTML = "";

  if (active.length === 0) {
    listArea.appendChild(createEmpty(view, done.length));
  } else {
    for (const g of groupTasks(active, view)) {
      if (g.title) {
        const h = el("h2", "group-title " + g.cls, g.title);
        h.appendChild(el("span", "n", String(g.tasks.length)));
        listArea.appendChild(h);
      }
      listArea.appendChild(createList(g.tasks));
    }
  }

  if (done.length) {
    const header = el("div", "done-header");
    const toggle = el("button", "done-toggle" + (prefs.showDone ? " open" : ""));
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", prefs.showDone);
    toggle.innerHTML = ICON.chevron;
    toggle.append(`完了済み ${done.length}`);
    toggle.addEventListener("click", () => {
      prefs.showDone = !prefs.showDone;
      savePrefs();
      render();
    });
    const clear = el("button", "link-btn", "完了済みを削除");
    clear.type = "button";
    clear.addEventListener("click", () => removeTasks(done));
    header.append(toggle, clear);
    listArea.appendChild(header);
    if (prefs.showDone) listArea.appendChild(createList(done));
  }
}

function createEmpty(view, doneCount) {
  const box = el("div", "empty");
  box.innerHTML = search ? ICON.search : ICON.done;
  let msg = "タスクはありません";
  let small = "上の入力欄からタスクを追加しましょう";
  if (loadState === "loading" && !search) {
    msg = "読み込み中…";
    small = "サーバーからタスクを読み込んでいます";
  } else if (loadState === "error" && !search) {
    msg = "サーバーに接続できません";
    small = "Apacheが動いているか確認し、ページを再読み込みしてください";
  } else if (search) {
    msg = "一致するタスクはありません";
    small = "別のキーワードで検索してください";
  } else if (doneCount) {
    msg = view === "today" ? "今日のタスクはすべて完了しました" : "すべて完了しました";
    small = "新しいタスクは上の欄から追加できます";
  } else if (view === "today") {
    msg = "今日が期限のタスクはありません";
  } else if (view === "upcoming") {
    small = "期限を設定したタスクがここに表示されます";
  } else if (view === "important") {
    small = "「優先度 高」にチェックを入れたタスクがここに表示されます";
  }
  box.append(el("p", null, msg), el("p", "small", small));
  return box;
}

function createList(tasks) {
  const ul = el("ul", "tasks");
  for (const t of tasks) ul.appendChild(t.id === editingId ? createEditItem(t) : createItem(t));
  return ul;
}

function createItem(t) {
  const li = el("li", "task" + (t.done ? " done" : ""));
  li.dataset.priority = t.priority;

  const check = el("button", "check");
  check.type = "button";
  check.title = t.done ? "未完了に戻す" : "完了にする";
  check.setAttribute("aria-label", check.title);
  check.innerHTML = ICON.check;
  check.addEventListener("click", () => toggleDone(t, li));

  const body = el("div", "body");
  body.addEventListener("dblclick", () => startEdit(t.id));
  body.appendChild(el("div", "title", t.title));
  if (t.detail) body.appendChild(el("div", "detail", t.detail));

  const meta = el("div", "meta");
  if (t.due) {
    const due = el("span", "chip due " + dueClass(t));
    due.innerHTML = ICON.calendar;
    due.append(dueLabel(t));
    meta.appendChild(due);
  }
  if (t.priority === PRIORITY_HIGH) {
    const prio = el("span", "chip prio high");
    prio.innerHTML = ICON.flag;
    prio.append("優先度 高");
    meta.appendChild(prio);
  }
  if (meta.childElementCount) body.appendChild(meta);

  const actions = el("div", "actions");
  const edit = el("button", "edit-btn");
  edit.type = "button";
  edit.title = "編集";
  edit.setAttribute("aria-label", "編集");
  edit.innerHTML = ICON.edit;
  edit.addEventListener("click", () => startEdit(t.id));

  const del = el("button", "delete-btn");
  del.type = "button";
  del.title = "削除";
  del.setAttribute("aria-label", "削除");
  del.innerHTML = ICON.trash;
  del.addEventListener("click", () => removeTasks([t]));

  actions.append(edit, del);
  li.append(check, body, actions);
  return li;
}

// 期限（日付・時刻・クイック選択）と優先度の入力欄を作る
function buildOptions(initial = {}) {
  const wrap = el("div", "options");

  const dueBox = el("div", "due-box");
  const date = document.createElement("input");
  date.type = "date";
  date.setAttribute("aria-label", "期限日");
  date.value = initial.due ? initial.due.slice(0, 10) : "";
  const time = document.createElement("input");
  time.type = "time";
  time.setAttribute("aria-label", "期限の時刻（任意）");
  time.value = initial.due ? initial.due.slice(11, 16) : "";
  dueBox.append(date, time);

  const quick = el("div", "quick");
  const presets = [
    ["今日", () => today()],
    ["明日", () => addDays(today(), 1)],
    ["来週", nextMonday],
    ["なし", () => ""],
  ];
  for (const [label, fn] of presets) {
    const b = el("button", "quick-btn", label);
    b.type = "button";
    b.title = label === "来週" ? "来週の月曜日" : label === "なし" ? "期限をなしにする" : label;
    b.addEventListener("click", () => {
      date.value = fn();
      if (!date.value) time.value = "";
    });
    quick.appendChild(b);
  }

  // チェックあり → 優先度「高」、チェックなし → 優先度「設定なし」
  const prioLabel = el("label", "prio-check");
  const prio = document.createElement("input");
  prio.type = "checkbox";
  prioLabel.innerHTML = ICON.flag;
  prioLabel.prepend(prio);
  prioLabel.append("優先度 高");
  const setPrio = (v) => {
    prio.checked = v === PRIORITY_HIGH;
  };
  const getPrio = () => (prio.checked ? PRIORITY_HIGH : PRIORITY_NONE);
  setPrio(initial.priority);

  wrap.append(dueBox, quick, prioLabel);
  return { wrap, date, time, prio, setPrio, getPrio };
}

function autoGrow(textarea) {
  const grow = () => {
    textarea.style.height = "auto";
    textarea.style.height = textarea.scrollHeight + "px";
  };
  textarea.addEventListener("input", grow);
  return grow;
}

function createEditItem(t) {
  const li = el("li", "task editing");
  const f = el("form", "edit-form");
  f.autocomplete = "off";

  const title = document.createElement("input");
  title.type = "text";
  title.className = "title-input";
  title.placeholder = "件名";
  title.maxLength = 100;
  title.value = t.title;

  const detail = document.createElement("textarea");
  detail.className = "detail-input";
  detail.placeholder = "詳細（任意）";
  detail.rows = 1;
  detail.maxLength = 1000;
  detail.value = t.detail;
  const grow = autoGrow(detail);

  const opts = buildOptions(t);
  const buttons = el("div", "edit-buttons");
  const cancelBtn = el("button", "btn-secondary", "キャンセル");
  cancelBtn.type = "button";
  const saveBtn = el("button", "btn-primary", "保存");
  saveBtn.type = "submit";
  buttons.append(cancelBtn, saveBtn);

  const footer = el("div", "form-footer");
  footer.append(opts.wrap, buttons);
  f.append(title, detail, footer);
  li.appendChild(f);

  const cancel = () => {
    editingId = null;
    render();
  };

  f.addEventListener("submit", (e) => {
    e.preventDefault();
    const value = title.value.trim();
    if (!value) {
      title.focus();
      return;
    }
    t.title = value;
    t.detail = detail.value.trim();
    t.due = combineDue(opts.date.value, opts.time.value);
    t.priority = opts.getPrio();
    editingId = null;
    save();
    render();
  });
  cancelBtn.addEventListener("click", cancel);
  f.addEventListener("keydown", (e) => {
    if (e.key === "Escape") cancel();
    if (e.key === "Enter" && e.ctrlKey) f.requestSubmit();
  });

  setTimeout(() => {
    grow();
    title.focus();
    title.select();
  });
  return li;
}

/* ===== 操作 ===== */

function startEdit(id) {
  editingId = id;
  render();
}

function toggleDone(t, li) {
  if (li.classList.contains("completing")) return;
  const finish = () => {
    t.done = !t.done;
    t.completedAt = t.done ? Date.now() : null;
    save();
    render();
    if (t.done) {
      showToast(`「${t.title}」を完了しました`, () => {
        t.done = false;
        t.completedAt = null;
        save();
        render();
      });
    }
  };
  if (t.done) {
    finish();
  } else {
    li.classList.add("completing");
    setTimeout(finish, 350);
  }
}

function removeTasks(targets) {
  const removed = targets.map((t) => ({ t, index: todos.indexOf(t) })).filter((r) => r.index >= 0);
  if (!removed.length) return;
  todos = todos.filter((t) => !targets.includes(t));
  if (targets.some((t) => t.id === editingId)) editingId = null;
  save();
  render();
  const msg = removed.length === 1 ? `「${removed[0].t.title}」を削除しました` : `${removed.length}件のタスクを削除しました`;
  showToast(msg, () => {
    for (const r of removed.sort((a, b) => a.index - b.index)) {
      todos.splice(Math.min(r.index, todos.length), 0, r.t);
    }
    save();
    render();
  });
}

function showToast(message, undo) {
  clearTimeout(toastTimer);
  toastMsg.textContent = message;
  toastUndo.hidden = !undo;
  toastUndo.onclick = () => {
    hideToast();
    undo();
  };
  toast.hidden = false;
  toastTimer = setTimeout(hideToast, 5000);
}

function hideToast() {
  clearTimeout(toastTimer);
  toast.hidden = true;
}

/* ===== 追加フォーム ===== */

const addOpts = buildOptions();
$("add-options").appendChild(addOpts.wrap);
const growDetail = autoGrow(detailInput);

// ビューに合わせて初期値を入れる（今日 → 期限を今日、重要 → 優先度を高）
function resetAddForm() {
  titleInput.value = "";
  detailInput.value = "";
  growDetail();
  addOpts.date.value = prefs.view === "today" ? today() : "";
  addOpts.time.value = "";
  addOpts.setPrio(prefs.view === "important" ? PRIORITY_HIGH : PRIORITY_NONE);
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const title = titleInput.value.trim();
  if (!title) {
    titleInput.focus();
    return;
  }
  const task = {
    id: newId(),
    title,
    detail: detailInput.value.trim(),
    due: combineDue(addOpts.date.value, addOpts.time.value),
    priority: addOpts.getPrio(),
    done: false,
    createdAt: Date.now(),
    completedAt: null,
  };
  todos.push(task);
  save();
  resetAddForm();
  render();
  titleInput.focus();
  if (!search && !inView(task, prefs.view)) {
    showToast(`「${task.title}」を追加しました（「すべて」に表示されます）`);
  }
});

detailInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.ctrlKey) form.requestSubmit();
});

/* ===== ナビゲーション・検索・並べ替え ===== */

navButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    prefs.view = btn.dataset.view;
    savePrefs();
    search = "";
    searchInput.value = "";
    editingId = null;
    if (!titleInput.value.trim()) resetAddForm();
    render();
  });
});

searchInput.addEventListener("input", () => {
  search = searchInput.value.trim();
  editingId = null;
  render();
});
searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    searchInput.value = "";
    search = "";
    render();
    searchInput.blur();
  }
});

sortSelect.value = prefs.sort;
sortSelect.addEventListener("change", () => {
  prefs.sort = sortSelect.value;
  savePrefs();
  render();
});

/* ===== テーマ ===== */

const darkMedia = matchMedia("(prefers-color-scheme: dark)");

function applyTheme() {
  const dark = prefs.theme === "dark" || (prefs.theme === "auto" && darkMedia.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  themeColorMeta.content = getComputedStyle(document.documentElement).getPropertyValue("--paper").trim();
  themeLabel.textContent = THEMES[prefs.theme];
}

darkMedia.addEventListener("change", applyTheme);
$("theme-toggle").addEventListener("click", () => {
  const order = ["auto", "light", "dark"];
  prefs.theme = order[(order.indexOf(prefs.theme) + 1) % order.length];
  savePrefs();
  applyTheme();
});

/* ===== バックアップ ===== */

$("export-btn").addEventListener("click", () => {
  const data = { app: "my-todo", version: 2, exportedAt: new Date().toISOString(), todos };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `todo-backup-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  showToast("バックアップファイルを保存しました");
});

$("import-btn").addEventListener("click", () => importInput.click());

importInput.addEventListener("change", async () => {
  const file = importInput.files[0];
  importInput.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const list = Array.isArray(data) ? data : data.todos;
    if (!Array.isArray(list)) throw new Error("invalid");
    const items = list.map(normalize).filter(Boolean);
    if (!confirm(`${items.length}件のタスクを読み込みます。\n同じタスクがある場合はファイルの内容で上書きされます。よろしいですか？`)) return;
    const map = new Map(todos.map((t) => [t.id, t]));
    for (const t of items) map.set(t.id, t);
    todos = [...map.values()];
    editingId = null;
    save();
    render();
    showToast(`${items.length}件のタスクを読み込みました`);
  } catch {
    alert("バックアップファイルを読み込めませんでした。ファイルを確認してください。");
  }
});

/* ===== キーボードショートカット ===== */

document.addEventListener("keydown", (e) => {
  const tag = e.target.tagName;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "n" || e.key === "N") {
    e.preventDefault();
    titleInput.focus();
  } else if (e.key === "/") {
    e.preventDefault();
    searchInput.focus();
  }
});

// 1分ごとに、サーバーから読み直して他の機器での変更を取り込む（期限切れの表示も更新される）
setInterval(() => {
  if (document.visibilityState === "visible" && canRefresh()) {
    loadFromServer({ quiet: true });
  } else if (editingId === null && !listArea.contains(document.activeElement)) {
    render();
  }
}, 60 * 1000);

// 別のタブやアプリから戻ってきたときも読み直す
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && canRefresh()) loadFromServer({ quiet: true });
});

// 保存が終わる前にページを閉じようとしたら確認する
window.addEventListener("beforeunload", (e) => {
  if (dirty || syncing) {
    e.preventDefault();
    e.returnValue = "";
  }
});

applyTheme();
resetAddForm();
render();
const ready = loadFromServer();
