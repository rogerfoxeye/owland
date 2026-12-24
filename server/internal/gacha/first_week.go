package gacha

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"time"

	"owland/server/internal/catalog"
)

const (
	firstLimit  = 20
	firstWindow = 144 * time.Hour
)

type FirstWeek struct {
	DueAt  int64  `json:"dueAt,omitempty"`
	GiftID string `json:"giftId,omitempty"`
}

func userOwnsWeeklySSR(ctx context.Context, conn *sql.Conn, id int64) (bool, error) {
	rows, err := conn.QueryContext(ctx, "SELECT mecha_id FROM user_mechas WHERE user_id=?", id)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var mecha string
		if err := rows.Scan(&mecha); err != nil {
			return false, err
		}
		if catalog.IsWeeklySSR(mecha) {
			return true, nil
		}
	}
	return false, rows.Err()
}

// Legacy accounts missing a row are enrolled once on first activity: accounts that
// already own a weekly SSR are marked resolved immediately; others receive one
// 144-hour window. Due grants resolve against the pool at the deadline, even if
// the server was offline through several rotations.
func firstWeekTx(ctx context.Context, conn *sql.Conn, pools *catalog.GachaPoolsFile, id, now int64) (FirstWeek, error) {
	var f FirstWeek
	var resolved sql.NullInt64
	err := conn.QueryRowContext(ctx, "SELECT due_at,resolved_at,gift_id FROM first_week_ssr WHERE user_id=?", id).Scan(&f.DueAt, &resolved, &f.GiftID)
	if errors.Is(err, sql.ErrNoRows) {
		owned, err := userOwnsWeeklySSR(ctx, conn, id)
		if err != nil {
			return FirstWeek{}, err
		}
		if owned {
			_, err = conn.ExecContext(ctx, "INSERT INTO first_week_ssr(user_id,due_at,resolved_at,gift_id) VALUES(?,?,?,'')", id, now, now)
			return FirstWeek{}, err
		}
		dueAt := now + firstWindow.Milliseconds()
		if _, err := conn.ExecContext(ctx, "INSERT INTO first_week_ssr(user_id,due_at) VALUES(?,?)", id, dueAt); err != nil {
			return FirstWeek{}, err
		}
		return FirstWeek{DueAt: dueAt}, nil
	}
	if err != nil {
		return FirstWeek{}, err
	}
	if resolved.Valid {
		f.DueAt = 0
		return f, nil
	}
	// Also respect mechas granted outside gacha.
	owned, err := userOwnsWeeklySSR(ctx, conn, id)
	if err != nil {
		return FirstWeek{}, err
	}
	if !owned {
		if now < f.DueAt {
			return f, nil
		}
		active := pools.WeeklyPools(time.UnixMilli(f.DueAt)).Pools
		if len(active) != 1 || len(active[0].FeaturedMechaIDs) == 0 {
			return FirstWeek{}, ErrPoolInactive
		}
		f.GiftID = active[0].FeaturedMechaIDs[0]
		if _, err = conn.ExecContext(ctx, "INSERT INTO user_mechas(user_id,mecha_id,level,star,shards,chip_slot_1,chip_slot_2,is_equipped,obtained_at,updated_at) VALUES(?,?,1,0,0,'','',0,?,?)", id, f.GiftID, now, now); err != nil {
			return FirstWeek{}, err
		}
	}
	f.DueAt = 0
	_, err = conn.ExecContext(ctx, "UPDATE first_week_ssr SET resolved_at=?, gift_id=? WHERE user_id=?", now, f.GiftID, id)
	return f, err
}

func ResolveFirstWeek(ctx context.Context, db *sql.DB, pools *catalog.GachaPoolsFile, id, now int64) (f FirstWeek, err error) {
	// Lobby refreshes usually need only a read. Recheck missing rows (one-time
	// legacy enrollment) and due grants under the write lock.
	err = db.QueryRowContext(ctx, "SELECT CASE WHEN resolved_at IS NULL THEN due_at ELSE 0 END,gift_id FROM first_week_ssr WHERE user_id=?", id).Scan(&f.DueAt, &f.GiftID)
	if err == nil && (f.DueAt == 0 || now < f.DueAt) {
		return f, nil
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return FirstWeek{}, err
	}
	err = withImmediateTx(ctx, db, func(conn *sql.Conn) error {
		var e error
		f, e = firstWeekTx(ctx, conn, pools, id, now)
		return e
	})
	return
}

func (s *Service) deliverDue(ctx context.Context) error {
	now := s.Now().UnixMilli()
	rows, err := s.sqlDB.QueryContext(ctx, "SELECT user_id FROM first_week_ssr WHERE resolved_at IS NULL AND due_at<=? ORDER BY due_at LIMIT 100", now)
	if err != nil {
		return err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			return err
		}
		ids = append(ids, id)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		if _, err = ResolveFirstWeek(ctx, s.sqlDB, s.catalog.Snapshot().GachaPools, id, now); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) RunFirstWeek(ctx context.Context) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for {
		if err := s.deliverDue(ctx); err != nil && ctx.Err() == nil {
			log.Printf("first week delivery: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
