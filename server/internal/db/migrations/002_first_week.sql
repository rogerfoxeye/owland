CREATE TABLE first_week_ssr (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    due_at INTEGER NOT NULL,
    resolved_at INTEGER,
    gift_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX first_week_pending ON first_week_ssr(due_at) WHERE resolved_at IS NULL;
