// テストの準備：テスト用DB（todo_test）を決まったデータにしてから、アプリとテストを読み込む
window.__errors = [];
window.addEventListener("error", (e) => window.__errors.push(`${e.message} (${e.filename}:${e.lineno})`));
window.addEventListener("unhandledrejection", (e) => window.__errors.push(`unhandled: ${e.reason}`));

const __q = new URLSearchParams(location.search);
const __API = "/__test/api.php";
const __d = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const __task = (id, title, detail, due, priority, done, createdAt, completedAt = null) =>
  ({ id, title, detail, due, priority, done, createdAt, completedAt });

const __seed = [
  __task("a", "期限なしのタスク", "", "", 4, false, 1),
  __task("b", "資料作成", "会議用のスライド\n10枚程度", __d(0) + "T18:00", 4, false, 2),
  __task("c", "請求書を送る", "", __d(-1), 1, false, 3),
  __task("d", "牛乳を買う", "", __d(0), 1, false, 4),
  __task("e", "歯医者の予約", "電話で予約する", __d(1) + "T10:00", 1, false, 5),
  __task("f", "旅行の計画", "", __d(5), 4, false, 6),
  __task("g", "メール返信", "", __d(0), 4, true, 7, Date.now()),
];

async function __post(body, headers = { "Content-Type": "application/json", "X-Requested-With": "todo-app" }) {
  return fetch(__API, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

async function __resetDb() {
  const list = (await (await fetch(__API, { cache: "no-store" })).json()).todos;
  const res = await __post({ upserts: __seed, deletes: list.map((t) => t.id).filter((id) => !__seed.some((s) => s.id === id)) });
  if (!res.ok) throw new Error(`seed failed: ${res.status} ${await res.text()}`);
}

function __loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`load failed: ${src}`));
    document.body.appendChild(s);
  });
}

localStorage.clear();
localStorage.setItem("my-todo-prefs", JSON.stringify({
  view: __q.get("view") || "all",
  sort: "due",
  theme: __q.get("theme") || "light",
  showDone: __q.get("mode") === "shot",
}));

(async () => {
  try {
    await __resetDb();
  } catch (e) {
    window.__errors.push(String(e.message || e));
  }
  await __loadScript("/__test/app.js");
  if (__q.get("mode") === "test") await __loadScript("/__kit/tests.js");
})();
