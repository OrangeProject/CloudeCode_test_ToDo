<?php
// PostgreSQLへの接続
declare(strict_types=1);

function db(): PDO
{
    static $pdo = null;
    if ($pdo instanceof PDO) {
        return $pdo;
    }
    $c = require __DIR__ . '/config.php';
    $password = trim((string) @file_get_contents($c['password_file']));
    if ($password === '') {
        throw new RuntimeException('DBのパスワードファイルを読めません: ' . $c['password_file']);
    }
    $dsn = sprintf('pgsql:host=%s;port=%d;dbname=%s', $c['host'], $c['port'], $c['dbname']);
    $pdo = new PDO($dsn, $c['user'], $password, [
        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES   => false,
    ]);
    return $pdo;
}
