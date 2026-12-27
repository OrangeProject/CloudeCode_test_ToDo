<?php
// ToDoリストのAPI
//   GET  api.php                         … タスクの一覧を返す
//   POST api.php {upserts:[...], deletes:[...]} … 追加・更新・削除をまとめて1回で保存する
declare(strict_types=1);

require __DIR__ . '/db.php';

const MAX_ITEMS = 5000;
const MAX_BODY_BYTES = 5_000_000;

function respond(int $status, array $body): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($body, JSON_UNESCAPED_UNICODE);
    exit;
}

function validId(mixed $id): bool
{
    return is_string($id) && preg_match('/^[A-Za-z0-9_-]{1,64}$/', $id) === 1;
}

function validMillis(mixed $v): bool
{
    return is_int($v) && $v >= 0 && $v < 32503680000000; // 3000年まで
}

// ブラウザから届いたタスクを確かめ、DBに入れる形にする。問題があればエラー文を返す
function validateTodo(mixed $t): array|string
{
    if (!is_array($t)) {
        return 'データの形式が正しくありません';
    }
    if (!validId($t['id'] ?? null)) {
        return 'IDが正しくありません';
    }
    $title = is_string($t['title'] ?? null) ? trim($t['title']) : '';
    if ($title === '' || mb_strlen($title) > 100) {
        return '件名は1〜100文字で入力してください';
    }
    $detail = $t['detail'] ?? '';
    if (!is_string($detail) || mb_strlen($detail) > 1000) {
        return '詳細は1000文字以内で入力してください';
    }

    $due = $t['due'] ?? '';
    $dueDate = null;
    $dueTime = null;
    if (!is_string($due)) {
        return '期限の形式が正しくありません';
    }
    if ($due !== '') {
        if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/', $due, $m)) {
            return '期限の形式が正しくありません';
        }
        if (!checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
            return '期限の日付が正しくありません';
        }
        $dueDate = "{$m[1]}-{$m[2]}-{$m[3]}";
        if (isset($m[4])) {
            if ((int) $m[4] > 23 || (int) $m[5] > 59) {
                return '期限の時刻が正しくありません';
            }
            $dueTime = "{$m[4]}:{$m[5]}";
        }
    }

    $priority = $t['priority'] ?? 4;
    if ($priority !== 1 && $priority !== 4) {
        return '優先度が正しくありません';
    }
    $done = $t['done'] ?? false;
    if (!is_bool($done)) {
        return '完了の値が正しくありません';
    }
    $createdAt = $t['createdAt'] ?? 0;
    if (!validMillis($createdAt)) {
        return '作成日時が正しくありません';
    }
    $completedAt = $t['completedAt'] ?? null;
    if ($completedAt !== null && !validMillis($completedAt)) {
        return '完了日時が正しくありません';
    }

    return [
        'id' => $t['id'], 'title' => $title, 'detail' => $detail,
        'due_date' => $dueDate, 'due_time' => $dueTime, 'priority' => $priority,
        'done' => $done, 'created_at' => $createdAt, 'completed_at' => $completedAt,
    ];
}

function listTodos(): array
{
    $rows = db()->query(
        "SELECT id, title, detail,
                to_char(due_date, 'YYYY-MM-DD') AS due_date,
                to_char(due_time, 'HH24:MI')    AS due_time,
                priority, done, created_at, completed_at
           FROM todos
          ORDER BY created_at, id"
    )->fetchAll();

    return array_map(static fn(array $r): array => [
        'id'          => $r['id'],
        'title'       => $r['title'],
        'detail'      => $r['detail'],
        'due'         => $r['due_date'] === null ? '' : $r['due_date'] . ($r['due_time'] === null ? '' : 'T' . $r['due_time']),
        'priority'    => (int) $r['priority'],
        'done'        => $r['done'] === true || $r['done'] === 't' || $r['done'] === 1,
        'createdAt'   => (int) $r['created_at'],
        'completedAt' => $r['completed_at'] === null ? null : (int) $r['completed_at'],
    ], $rows);
}

function sync(array $rows, array $deleteIds): void
{
    $pdo = db();
    $pdo->beginTransaction();
    try {
        $upsert = $pdo->prepare(
            'INSERT INTO todos (id, title, detail, due_date, due_time, priority, done, created_at, completed_at)
             VALUES (:id, :title, :detail, :due_date, :due_time, :priority, :done, :created_at, :completed_at)
             ON CONFLICT (id) DO UPDATE SET
               title = EXCLUDED.title, detail = EXCLUDED.detail,
               due_date = EXCLUDED.due_date, due_time = EXCLUDED.due_time,
               priority = EXCLUDED.priority, done = EXCLUDED.done,
               created_at = EXCLUDED.created_at, completed_at = EXCLUDED.completed_at,
               updated_at = now()'
        );
        foreach ($rows as $r) {
            $upsert->bindValue(':id', $r['id']);
            $upsert->bindValue(':title', $r['title']);
            $upsert->bindValue(':detail', $r['detail']);
            $upsert->bindValue(':due_date', $r['due_date'], $r['due_date'] === null ? PDO::PARAM_NULL : PDO::PARAM_STR);
            $upsert->bindValue(':due_time', $r['due_time'], $r['due_time'] === null ? PDO::PARAM_NULL : PDO::PARAM_STR);
            $upsert->bindValue(':priority', $r['priority'], PDO::PARAM_INT);
            $upsert->bindValue(':done', $r['done'], PDO::PARAM_BOOL);
            $upsert->bindValue(':created_at', $r['created_at'], PDO::PARAM_INT);
            $upsert->bindValue(':completed_at', $r['completed_at'], $r['completed_at'] === null ? PDO::PARAM_NULL : PDO::PARAM_INT);
            $upsert->execute();
        }
        $delete = $pdo->prepare('DELETE FROM todos WHERE id = :id');
        foreach ($deleteIds as $id) {
            $delete->execute([':id' => $id]);
        }
        $pdo->commit();
    } catch (Throwable $e) {
        $pdo->rollBack();
        throw $e;
    }
}

try {
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

    if ($method === 'GET') {
        respond(200, ['todos' => listTodos()]);
    }

    if ($method === 'POST') {
        // 他のサイトのページから勝手に送られないよう、JSON形式と独自ヘッダーを必須にする
        $contentType = $_SERVER['CONTENT_TYPE'] ?? '';
        if (($_SERVER['HTTP_X_REQUESTED_WITH'] ?? '') !== 'todo-app' || !str_starts_with($contentType, 'application/json')) {
            respond(403, ['error' => 'このリクエストは受け付けられません']);
        }
        $raw = file_get_contents('php://input', false, null, 0, MAX_BODY_BYTES + 1);
        if ($raw === false || strlen($raw) > MAX_BODY_BYTES) {
            respond(413, ['error' => 'データが大きすぎます']);
        }
        $data = json_decode($raw, true);
        if (!is_array($data)) {
            respond(400, ['error' => 'JSONの形式が正しくありません']);
        }
        $upserts = $data['upserts'] ?? [];
        $deletes = $data['deletes'] ?? [];
        if (!is_array($upserts) || !is_array($deletes) || !array_is_list($upserts) || !array_is_list($deletes)
            || count($upserts) > MAX_ITEMS || count($deletes) > MAX_ITEMS) {
            respond(400, ['error' => 'データの形式が正しくありません']);
        }
        $rows = [];
        foreach ($upserts as $i => $t) {
            $r = validateTodo($t);
            if (is_string($r)) {
                respond(400, ['error' => sprintf('%d件目: %s', $i + 1, $r)]);
            }
            $rows[] = $r;
        }
        foreach ($deletes as $id) {
            if (!validId($id)) {
                respond(400, ['error' => '削除するIDが正しくありません']);
            }
        }
        sync($rows, $deletes);
        respond(200, ['ok' => true, 'saved' => count($rows), 'deleted' => count($deletes)]);
    }

    header('Allow: GET, POST');
    respond(405, ['error' => 'このメソッドは使えません']);
} catch (Throwable $e) {
    error_log('todo api: ' . $e->getMessage());
    respond(500, ['error' => 'サーバーでエラーが発生しました']);
}
