-- 管理者のフラグ（1：管理者）．管理者の指定は scripts/set_admin.sh で行う
ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;
