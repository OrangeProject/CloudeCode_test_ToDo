<?php
// DBの接続設定。パスワードはこのファイルには書かず、リポジトリの外のファイルから読む
declare(strict_types=1);

// Apacheの設定（SetEnv TODO_DB_NAME）でテスト用DBに切り替える。許可したDB名以外は使わない
$dbName = $_SERVER['TODO_DB_NAME'] ?? getenv('TODO_DB_NAME') ?: 'todo';
if (!in_array($dbName, ['todo', 'todo_test'], true)) {
    $dbName = 'todo';
}

return [
    'host'          => '127.0.0.1',
    'port'          => 5432,
    'dbname'        => $dbName,
    'user'          => 'todo_app',
    'password_file' => 'C:/dev/my-app/secrets/todo-app-db.txt',
];
