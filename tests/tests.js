// ToDoリスト（サーバー版）の自動テスト。テスト用DB（todo_test）に対して動かす
(async () => {
  const results = [];
  const ok = (name, cond, info = "") => results.push(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && info ? `  (${info})` : ""}`);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const findLi = (title) => [...document.querySelectorAll("#list-area .task")].find((l) => l.querySelector(".title")?.textContent === title);
  const titles = () => [...document.querySelectorAll("#list-area .task:not(.done) .body .title")].map((e) => e.textContent);
  const groupNames = () => [...document.querySelectorAll(".group-title")].map((h) => h.firstChild.textContent);
  const nav = (v) => document.querySelector(`.nav [data-view="${v}"]`).click();
  // 保存（サーバーへの送信）が終わるまで待つ
  const flush = async () => {
    for (let i = 0; i < 100 && (syncing || dirty); i++) await (syncing || wait(50));
  };
  // DBに保存されている内容
  const stored = async () => (await (await fetch(__API, { cache: "no-store" })).json()).todos;
  const storedById = async (id) => (await stored()).find((t) => t.id === id);
  const postStatus = async (body, headers) => (await __post(body, headers)).status;
  const valid = (over = {}) => ({ id: "v1", title: "検証用", detail: "", due: "", priority: 4, done: false, createdAt: 1, completedAt: null, ...over });

  try {
    await ready;
    ok("読み込み時にエラーがない", __errors.length === 0, __errors.join(" / "));
    ok("サーバーから一覧を読み込める", loadState === "ok" && todos.length === __seed.length, `${loadState} ${todos.length}`);
    ok("保存状態が「サーバーに保存済み」", syncEl.textContent === "サーバーに保存済み" && syncEl.dataset.state === "ok");

    // 古い形式のデータの読み替え（バックアップファイルからの復元で使う）
    const v1 = normalize({ id: "x1", text: "1つ目の版", done: false });
    ok("1つ目の版のデータを変換できる（text→件名）", v1?.title === "1つ目の版" && v1.priority === 4 && v1.due === "");
    ok("日時の期限を保持", normalize({ title: "x", due: "2030-12-26T18:00" }).due === "2030-12-26T18:00");
    ok("以前の優先度「中」は「高」、「低」は「設定なし」", normalize({ title: "x", priority: 2 }).priority === 1 && normalize({ title: "x", priority: 3 }).priority === 4);
    ok("不正なデータを除外", normalize(null) === null && normalize({ title: "  " }) === null);
    ok("存在しない日付の期限は空にする", normalize({ title: "x", due: "2026-02-30" }).due === "" && normalize({ title: "x", due: "abc" }).due === "");
    ok("長すぎる件名は100文字に切り詰める", normalize({ title: "あ".repeat(150) }).title.length === 100);
    ok("使えない文字を含むIDは振り直す", /^[A-Za-z0-9_-]+$/.test(normalize({ id: "日本語ID", title: "x" }).id));

    // 初期表示
    ok("すべてビューに未完了タスクがすべて表示", titles().length === todos.filter((t) => !t.done).length);
    ok("グループの順番（期限切れ→今日→明日→今後→期限なし）",
      JSON.stringify(groupNames()) === JSON.stringify(["期限切れ", "今日", "明日", "今後", "期限なし"]), groupNames().join(","));
    ok("期限切れが赤で表示される", findLi("請求書を送る")?.querySelector(".chip.due.overdue") != null);
    ok("期限が「明日 10:00」と表示される", findLi("歯医者の予約")?.querySelector(".chip.due").textContent === "明日 10:00");
    ok("今日バッジの件数（期限切れ＋今日＝3）", document.querySelector('[data-count="today"]').textContent === "3");
    ok("重要バッジの件数（高＝3）", document.querySelector('[data-count="important"]').textContent === "3");
    ok("優先度の入力はチェックボックス", addOpts.prio.type === "checkbox");

    // 追加 → DBに保存
    titleInput.value = "テスト追加";
    detailInput.value = "詳細テキスト";
    addOpts.date.value = "2030-01-15";
    addOpts.time.value = "";
    addOpts.prio.closest("label").click();
    form.requestSubmit();
    let t = todos.find((x) => x.title === "テスト追加");
    ok("タスクを追加できる", !!t && !!findLi("テスト追加"));
    await flush();
    let row = await storedById(t?.id);
    ok("追加したタスクがDBに保存される", row?.title === "テスト追加" && row.detail === "詳細テキスト" && row.due === "2030-01-15" && row.priority === 1,
      JSON.stringify(row));
    ok("追加後に入力欄が空になりチェックが外れる", titleInput.value === "" && !addOpts.prio.checked);

    titleInput.value = "時刻のみ";
    addOpts.date.value = "";
    addOpts.time.value = "09:30";
    form.requestSubmit();
    await flush();
    const timeOnly = todos.find((x) => x.title === "時刻のみ");
    ok("時刻だけ入れると今日の日付でDBに保存", (await storedById(timeOnly.id))?.due === today() + "T09:30");

    const count = todos.length;
    titleInput.value = "   ";
    form.requestSubmit();
    ok("空の件名は追加しない", todos.length === count);

    const xss = '<img src=x onerror="window.__xss=1">';
    titleInput.value = xss;
    form.requestSubmit();
    await flush();
    await wait(50);
    ok("HTMLを含む件名も文字として安全に表示", !document.querySelector("#list-area img") && !window.__xss && !!findLi(xss));
    ok("HTMLを含む件名もそのままの文字でDBに保存", (await stored()).some((x) => x.title === xss));

    // 完了と元に戻す
    findLi("テスト追加").querySelector(".check").click();
    await wait(500);
    await flush();
    ok("完了にするとDBにも反映", t.done && (await storedById(t.id))?.done === true && !!(await storedById(t.id)).completedAt);
    ok("完了の通知が出る", !toast.hidden && toastMsg.textContent.includes("完了"));
    toastUndo.click();
    await flush();
    ok("完了を元に戻すとDBにも反映", !t.done && (await storedById(t.id))?.done === false && (await storedById(t.id)).completedAt === null);

    // 削除と元に戻す
    findLi("テスト追加").querySelector(".delete-btn").click();
    await flush();
    ok("削除するとDBからも消える", !todos.includes(t) && !(await storedById(t.id)));
    toastUndo.click();
    await flush();
    ok("削除を元に戻すとDBにも戻る", todos.includes(t) && (await storedById(t.id))?.title === "テスト追加");

    // 編集
    findLi("テスト追加").querySelector(".body").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    let ef = document.querySelector(".edit-form");
    ok("ダブルクリックで編集フォームが開く", !!ef);
    ef.querySelector(".title-input").value = "編集後";
    ef.querySelector('input[type="date"]').value = "2030-02-01";
    ef.querySelector('input[type="time"]').value = "14:00";
    ef.querySelector(".prio-check input").checked = false;
    ef.requestSubmit();
    await flush();
    row = await storedById(t.id);
    ok("編集内容がDBに保存される", row?.title === "編集後" && row.due === "2030-02-01T14:00" && row.priority === 4, JSON.stringify(row));

    findLi("編集後").querySelector(".edit-btn").click();
    ef = document.querySelector(".edit-form");
    ef.querySelector(".title-input").value = "取り消すはず";
    ef.querySelector(".title-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    ok("Esc で編集を取り消せる", t.title === "編集後" && !document.querySelector(".edit-form"));

    // ビュー
    nav("today");
    ok("今日ビュー：期限が今日以前のタスクだけ", titles().length >= 3 && titles().every((x) => {
      const task = todos.find((y) => y.title === x);
      return task.due && dueDate(task) <= today();
    }));
    nav("upcoming");
    const ug = groupNames();
    ok("予定ビュー：期限切れ→日付ごとのグループ", ug[0] === "期限切れ" && ug[1].startsWith("今日 · "), ug.join(","));
    ok("予定ビュー：期限なしは出ない", !titles().includes("期限なしのタスク"));
    nav("important");
    ok("重要ビュー：優先度「高」のタスクだけ", titles().length > 0 && titles().every((x) => todos.find((y) => y.title === x).priority === 1));
    nav("all");

    // 完了済みをまとめて削除
    document.querySelector(".done-toggle").click();
    const doneCount = todos.filter((x) => x.done).length;
    document.querySelector(".done-header .link-btn").click();
    await flush();
    ok("完了済みをまとめて削除するとDBからも消える", todos.every((x) => !x.done) && (await stored()).every((x) => !x.done));
    toastUndo.click();
    await flush();
    ok("まとめて削除を元に戻すとDBにも戻る", (await stored()).filter((x) => x.done).length === doneCount);

    // 検索・並べ替え
    searchInput.value = "スライド";
    searchInput.dispatchEvent(new Event("input"));
    ok("詳細の文字でも検索できる", JSON.stringify(titles()) === JSON.stringify(["資料作成"]), titles().join(","));
    searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    sortSelect.value = "priority";
    sortSelect.dispatchEvent(new Event("change"));
    const todayGroup = [...document.querySelectorAll(".group-title")].find((h) => h.firstChild.textContent === "今日");
    const todayTitles = [...todayGroup.nextElementSibling.querySelectorAll(".title")].map((e) => e.textContent);
    ok("優先度順：同じ日の中で優先度が高い順", todayTitles.indexOf("牛乳を買う") < todayTitles.indexOf("資料作成"), todayTitles.join(","));
    sortSelect.value = "due";
    sortSelect.dispatchEvent(new Event("change"));

    // バックアップからの復元（古い形式を含む）
    window.confirm = () => true;
    const backup = { todos: [{ id: "imp1", text: "復元した古いタスク", done: false }, { id: "imp2", title: "復元した中優先度", priority: 2, due: "2030-03-03" }] };
    const dt = new DataTransfer();
    dt.items.add(new File([JSON.stringify(backup)], "backup.json", { type: "application/json" }));
    importInput.files = dt.files;
    importInput.dispatchEvent(new Event("change"));
    await wait(300);
    await flush();
    const imp1 = await storedById("imp1");
    const imp2 = await storedById("imp2");
    ok("バックアップから復元するとDBに保存される（古い形式も変換）",
      imp1?.title === "復元した古いタスク" && imp2?.priority === 1 && imp2.due === "2030-03-03", JSON.stringify([imp1, imp2]));

    // 他の機器での変更を取り込む
    hideToast();
    document.activeElement?.blur();
    await __post({ upserts: [valid({ id: "other1", title: "他の機器で追加", createdAt: Date.now() })], deletes: ["imp1"] });
    await loadFromServer({ quiet: true });
    ok("他の機器での追加・削除が読み直しで反映される", !!findLi("他の機器で追加") && !todos.some((x) => x.id === "imp1"));

    // 保存に失敗したとき
    const realFetch = window.fetch;
    window.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
    titleInput.value = "オフライン中に追加";
    form.requestSubmit();
    await wait(100);
    ok("保存に失敗すると「保存できませんでした」と表示", syncEl.dataset.state === "error" && syncEl.textContent.includes("保存できませんでした"));
    ok("失敗の通知が出る", !toast.hidden && toastMsg.textContent.includes("保存できませんでした"));
    ok("失敗しても画面上のタスクは消えない", !!findLi("オフライン中に追加"));
    window.fetch = realFetch;
    await save();
    await flush();
    ok("通信が戻ると再保存される", syncEl.dataset.state === "ok" && (await stored()).some((x) => x.title === "オフライン中に追加"));

    // サーバー側のチェック（ブラウザを通さずにAPIを直接呼ぶ）
    const json = { "Content-Type": "application/json", "X-Requested-With": "todo-app" };
    ok("独自ヘッダーのない書き込みは拒否（403）", await postStatus({ upserts: [valid()] }, { "Content-Type": "application/json" }) === 403);
    ok("JSON以外の形式の書き込みは拒否（403）", await postStatus(JSON.stringify({ upserts: [valid()] }), { "Content-Type": "text/plain", "X-Requested-With": "todo-app" }) === 403);
    ok("壊れたJSONは拒否（400）", await postStatus("{broken", json) === 400);
    ok("優先度が1・4以外なら拒否（400）", await postStatus({ upserts: [valid({ priority: 2 })] }, json) === 400);
    ok("件名が101文字なら拒否（400）", await postStatus({ upserts: [valid({ title: "あ".repeat(101) })] }, json) === 400);
    ok("件名が空なら拒否（400）", await postStatus({ upserts: [valid({ title: "  " })] }, json) === 400);
    ok("存在しない日付なら拒否（400）", await postStatus({ upserts: [valid({ due: "2026-02-30" })] }, json) === 400);
    ok("不正なIDなら拒否（400）", await postStatus({ upserts: [valid({ id: "a'; DROP TABLE todos;--" })] }, json) === 400);
    const before = (await stored()).length;
    ok("1件でも不正があれば何も保存しない", await postStatus({ upserts: [valid({ id: "ok1" }), valid({ id: "ng1", priority: 9 })] }, json) === 400 &&
      (await stored()).length === before && !(await storedById("ok1")));
    const put = await fetch(__API, { method: "PUT" });
    ok("GET・POST以外は拒否（405）", put.status === 405);
    const get = await fetch(__API);
    ok("一覧はJSONで返る", get.headers.get("content-type").startsWith("application/json"));

    // 読み直し
    const snapshot = JSON.stringify([...todos].sort((a, b) => a.id.localeCompare(b.id)));
    await loadFromServer();
    ok("DBから読み直しても同じ内容", JSON.stringify([...todos].sort((a, b) => a.id.localeCompare(b.id))) === snapshot);

    ok("テスト中にエラーが出ていない", __errors.length === 0, __errors.join(" / "));
  } catch (e) {
    results.push(`FAIL  テストが途中で止まりました: ${e.message}\n${e.stack}`);
  }

  const fails = results.filter((r) => r.startsWith("FAIL")).length;
  const pre = document.createElement("pre");
  pre.id = "__results";
  pre.textContent = `RESULT ${results.length - fails}/${results.length}\n` + results.join("\n");
  document.body.appendChild(pre);
})();
