# ToDoリスト（サーバー版）のテスト
#   .\tests\run.ps1 -Mode all    (check / test / lan / shot / all)
# 前提：Apache（サービス Apache2.4）とPostgreSQLが動いていること。テストはテスト用DB（todo_test）を使う
param([string]$Mode = "all")
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$root = Split-Path $PSScriptRoot -Parent
$out = Join-Path $env:TEMP "todo-test"   # スクリーンショットやブラウザのプロファイルの置き場所
New-Item -ItemType Directory -Force $out | Out-Null
# 前回のキャッシュが残っていると、更新前のCSSやJSで表示されてしまうので、プロファイルを毎回作り直す
try { Remove-Item -Recurse -Force "$out\edge-profile" -ErrorAction Stop } catch {}
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"

# テスト用ページを本物の index.html から作る（/__kit/test.html として配信される）
$html = [IO.File]::ReadAllText("$root\public\index.html", [Text.Encoding]::UTF8)
# style.css と app.js には ?v=日付 のバージョン番号が付いている（キャッシュ対策）
$html = $html -replace 'href="style\.css(\?[^"]*)?"', 'href="/__test/style.css"'
$html = $html -replace '<script src="app\.js(\?[^"]*)?"></script>', '<script src="/__kit/seed.js"></script>'
if ($html -notmatch '/__test/style\.css' -or $html -notmatch '/__kit/seed\.js') { throw "index.html の style.css / app.js の読み込み行が見つかりません" }
[IO.File]::WriteAllText("$PSScriptRoot\test.html", $html, (New-Object Text.UTF8Encoding $false))

function Invoke-Edge([string[]]$extra) {
  $base = @("--headless", "--disable-gpu", "--no-first-run", "--user-data-dir=$out\edge-profile", "--virtual-time-budget=30000")
  Start-Process -FilePath $edge -ArgumentList ($base + $extra) -NoNewWindow -Wait `
    -RedirectStandardOutput "$out\out.txt" -RedirectStandardError "$out\err.txt"
  return [IO.File]::ReadAllText("$out\out.txt", [Text.Encoding]::UTF8)
}

function Get-Status([string]$url) {
  try { return (Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 10).StatusCode } catch { return [int]$_.Exception.Response.StatusCode }
}

if ($Mode -in "all", "check") {
  # 1. 本番のページ（http://localhost/）を開き、コンソールのエラーを確認する（読み込みだけで、データは変えない）
  $dom = Invoke-Edge @("--enable-logging=stderr", "--v=0", "--dump-dom", "http://localhost/")
  $errs = Get-Content "$out\err.txt" -Encoding UTF8 | Where-Object { $_ -match "CONSOLE|Uncaught|SyntaxError" -and $_ -notmatch "chrome-extension://" }
  "=== http://localhost/ のコンソール出力 ==="
  if ($errs) { $errs } else { "(エラーなし)" }
  "保存状態の表示: " + $(if ($dom -match 'id="sync-status"[^>]*>([^<]*)<') { $Matches[1] } else { "取得できず" })
}

if ($Mode -in "all", "test") {
  # 2. 自動テスト（テスト用DB）
  $dom = Invoke-Edge @("--dump-dom", "http://localhost/__kit/test.html?mode=test")
  "=== 自動テスト ==="
  if ($dom -match '(?s)<pre id="__results">(.*?)</pre>') { [Net.WebUtility]::HtmlDecode($Matches[1]) } else { "結果が取得できませんでした" }
}

if ($Mode -in "all", "lan") {
  # 3. 同じネットワークのIPアドレスでのアクセス（本体は見られる、テスト用は見られない）
  $ifIndex = (Get-NetRoute -DestinationPrefix 0.0.0.0/0 | Sort-Object RouteMetric | Select-Object -First 1).ifIndex
  $ip = (Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $ifIndex | Select-Object -First 1).IPAddress
  "=== LANアクセス（http://$ip/） ==="
  $checks = @(
    @("アプリ本体", "http://$ip/", 200),
    @("API（本番DB）", "http://$ip/api.php", 200),
    @("テスト用API（このPCのみ）", "http://$ip/__test/api.php", 403),
    @("テスト用ページ（このPCのみ）", "http://$ip/__kit/test.html", 403),
    @("サーバー側のファイル（非公開）", "http://$ip/server/config.php", 404),
    @("フォルダーの一覧表示（無効）", "http://localhost/__kit/", 403)
  )
  foreach ($c in $checks) {
    $s = Get-Status $c[1]
    "{0}  {1}: {2}（期待値 {3}）" -f $(if ($s -eq $c[2]) { "PASS" } else { "FAIL" }), $c[0], $s, $c[2]
  }
  $fw = Get-NetFirewallRule -DisplayName "Apache HTTP Server (ToDo, LAN)" -ErrorAction SilentlyContinue
  "{0}  ファイアウォールの許可（プライベートのみ）: {1}" -f $(if ($fw -and $fw.Enabled -eq "True" -and $fw.Profile -eq "Private") { "PASS" } else { "FAIL" }), $(if ($fw) { "$($fw.Profile)" } else { "なし" })
  $pg = Get-NetTCPConnection -State Listen -LocalPort 5432 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalAddress -Unique
  "{0}  PostgreSQLはこのPCからだけ接続できる: {1}" -f $(if ($pg -and -not ($pg | Where-Object { $_ -notin "127.0.0.1", "::1" })) { "PASS" } else { "FAIL" }), ($pg -join ", ")
}

if ($Mode -in "all", "shot") {
  # 4. スクリーンショット（テスト用DBのサンプルデータ）
  $shots = @(
    @{ name = "shot-light.png"; q = "mode=shot&view=all&theme=light"; size = "1280,1000" },
    @{ name = "shot-dark.png"; q = "mode=shot&view=today&theme=dark"; size = "1280,800" },
    @{ name = "shot-narrow.png"; q = "mode=shot&view=upcoming&theme=light"; size = "600,1000" }
  )
  foreach ($s in $shots) {
    Invoke-Edge @("--hide-scrollbars", "--window-size=$($s.size)", "--screenshot=$out\$($s.name)", "http://localhost/__kit/test.html?$($s.q)") | Out-Null
    "screenshot: $out\$($s.name)"
  }
}
