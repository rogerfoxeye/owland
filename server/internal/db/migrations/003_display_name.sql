-- 兼容已有同名机师，禁止新增同名或改成已占用的昵称。
CREATE INDEX users_display_name_ci ON users(display_name COLLATE NOCASE);

CREATE TRIGGER users_display_name_insert BEFORE INSERT ON users
WHEN EXISTS (SELECT 1 FROM users WHERE display_name = NEW.display_name COLLATE NOCASE)
BEGIN
    SELECT RAISE(ABORT, 'display_name_taken');
END;

CREATE TRIGGER users_display_name_update BEFORE UPDATE OF display_name ON users
WHEN NEW.display_name <> OLD.display_name COLLATE NOCASE
 AND EXISTS (SELECT 1 FROM users WHERE display_name = NEW.display_name COLLATE NOCASE)
BEGIN
    SELECT RAISE(ABORT, 'display_name_taken');
END;
