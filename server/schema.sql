-- ToDoリストのテーブル定義（PostgreSQL）
-- 適用: psql -U todo_app -h localhost -d todo -f schema.sql

CREATE TABLE IF NOT EXISTS todos (
  id           varchar(64)   PRIMARY KEY,
  title        varchar(100)  NOT NULL CHECK (length(btrim(title)) > 0),
  detail       varchar(1000) NOT NULL DEFAULT '',
  due_date     date,
  due_time     time(0),
  priority     smallint      NOT NULL DEFAULT 4 CHECK (priority IN (1, 4)),
  done         boolean       NOT NULL DEFAULT false,
  created_at   bigint        NOT NULL,
  completed_at bigint,
  updated_at   timestamptz   NOT NULL DEFAULT now(),
  CHECK (due_time IS NULL OR due_date IS NOT NULL)
);

COMMENT ON TABLE  todos              IS 'ToDoリストのタスク';
COMMENT ON COLUMN todos.id           IS 'タスクID（ブラウザ側で発行）';
COMMENT ON COLUMN todos.title        IS '件名';
COMMENT ON COLUMN todos.detail       IS '詳細';
COMMENT ON COLUMN todos.due_date     IS '期限の日付（なしはNULL）';
COMMENT ON COLUMN todos.due_time     IS '期限の時刻（日付のみの期限はNULL）';
COMMENT ON COLUMN todos.priority     IS '優先度（1=高、4=設定なし）';
COMMENT ON COLUMN todos.done         IS '完了したか';
COMMENT ON COLUMN todos.created_at   IS '作成日時（UNIX時間のミリ秒）';
COMMENT ON COLUMN todos.completed_at IS '完了日時（UNIX時間のミリ秒、未完了はNULL）';
COMMENT ON COLUMN todos.updated_at   IS '最終更新日時';
