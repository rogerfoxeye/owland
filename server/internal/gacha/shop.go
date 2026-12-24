package gacha

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"owland/server/internal/auth"
)

type offer struct {
	Item   string `json:"item"`
	Amount int    `json:"amount"`
	Price  int    `json:"price"`
}

var offers = []offer{{"alloy", 10, 200}, {"tickets", 1, 800}, {"shards", 5, 300}}
var errInvalidExchange = errors.New("invalid exchange")

type exchangeRequest struct {
	Item    string `json:"item"`
	MechaID string `json:"mechaId"`
	Key     string `json:"idempotencyKey"`
}

func (h *Handler) handleShop(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"offers": offers})
}

func (h *Handler) handleExchange(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, 401, map[string]string{"error": "unauthorized"})
		return
	}
	var req exchangeRequest
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req) != nil {
		writeJSON(w, 400, map[string]string{"error": "invalid_json", "message": "兑换请求无效"})
		return
	}
	wallet, err := h.svc.exchange(r.Context(), user.ID, req)
	switch {
	case errors.Is(err, errInvalidExchange):
		writeJSON(w, 400, map[string]string{"error": "invalid_exchange", "message": "请检查商品和已拥有的机甲"})
	case errors.Is(err, ErrInsufficientFunds):
		writeJSON(w, 400, map[string]string{"error": "insufficient_credits", "message": "信用点不足"})
	case err != nil:
		writeJSON(w, 500, map[string]string{"error": "exchange_failed", "message": "兑换暂时不可用，请重试"})
	default:
		writeJSON(w, 200, map[string]any{"wallet": wallet})
	}
}

func (s *Service) exchange(ctx context.Context, userID int64, req exchangeRequest) (WalletView, error) {
	var wallet WalletView
	var product offer
	for _, o := range offers {
		if o.Item == req.Item {
			product = o
			break
		}
	}
	if product.Price == 0 || strings.TrimSpace(req.Key) == "" || len(req.Key) > 96 || (req.Item == "shards") != (req.MechaID != "") {
		return wallet, errInvalidExchange
	}
	reason := "shop:" + req.Item + ":" + req.MechaID
	err := withImmediateTx(ctx, s.sqlDB, func(conn *sql.Conn) error {
		var err error
		wallet, err = loadWalletConn(ctx, conn, userID)
		if err != nil {
			return err
		}
		fuel := s.catalog.Snapshot().Progression.Rules.NormalizedBattleFuel()
		wallet.MaxBattleFuel, wallet.QuestionsPerBattle = fuel.MaxFuel, fuel.QuestionsPerBattle
		// 同一玩家的扣款流水同时作为兑换凭据。写事务串行处理并发重试。
		var previous string
		err = conn.QueryRowContext(ctx, `SELECT reason FROM currency_ledger WHERE user_id=? AND currency='credits' AND reason LIKE 'shop:%' AND ref_id=?`, userID, req.Key).Scan(&previous)
		if err == nil {
			if previous != reason {
				return errInvalidExchange
			}
			return nil
		}
		if err != sql.ErrNoRows {
			return err
		}
		if wallet.Credits < product.Price {
			return ErrInsufficientFunds
		}
		now := s.Now().UnixMilli()
		wallet.Credits -= product.Price
		var after int
		switch req.Item {
		case "tickets":
			wallet.Tickets += product.Amount
			after = wallet.Tickets
		case "alloy":
			wallet.Alloy += product.Amount
			after = wallet.Alloy
		case "shards":
			err = conn.QueryRowContext(ctx, `UPDATE user_mechas SET shards=shards+?,updated_at=? WHERE user_id=? AND mecha_id=? RETURNING shards`, product.Amount, now, userID, req.MechaID).Scan(&after)
			if err == sql.ErrNoRows {
				return errInvalidExchange
			}
			if err != nil {
				return err
			}
		}
		if _, err = conn.ExecContext(ctx, `UPDATE wallets SET credits=?,tickets=?,alloy=?,updated_at=? WHERE user_id=?`, wallet.Credits, wallet.Tickets, wallet.Alloy, now, userID); err != nil {
			return err
		}
		if err = insertLedger(ctx, conn, userID, "credits", -product.Price, wallet.Credits, reason, req.Key, now); err != nil {
			return err
		}
		return insertLedger(ctx, conn, userID, req.Item, product.Amount, after, reason, req.Key, now)
	})
	return wallet, err
}
