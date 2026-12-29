-- 允许历史账号共存。注册时在同一条写语句内检查，避免并发重名。
CREATE INDEX users_username_ci ON users(username COLLATE NOCASE);

CREATE TRIGGER users_username_insert BEFORE INSERT ON users
WHEN EXISTS (SELECT 1 FROM users WHERE username = NEW.username COLLATE NOCASE)
BEGIN
    SELECT RAISE(ABORT, 'username_taken');
END;
