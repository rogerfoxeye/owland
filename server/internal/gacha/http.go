package gacha

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"owland/server/internal/auth"
)

type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

// RegisterRoutes 注册抽卡池查询、保底抽卡与历史流水 HTTP 端点。
func (h *Handler) RegisterRoutes(mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	mux.Handle("GET /api/shop", authMW(http.HandlerFunc(h.handleShop)))
	mux.Handle("POST /api/shop/exchange", authMW(http.HandlerFunc(h.handleExchange)))
	mux.Handle("GET /api/gacha/pools", authMW(http.HandlerFunc(h.handleListPools)))
	mux.Handle("POST /api/gacha/pull", authMW(http.HandlerFunc(h.handlePull)))
	mux.Handle("GET /api/gacha/history", authMW(http.HandlerFunc(h.handleHistory)))
}

func (h *Handler) handleListPools(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	pools, wallet, err := h.svc.ListPools(r.Context(), user)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "读取卡池列表失败"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"pools":  pools,
		"wallet": wallet,
	})
}

func (h *Handler) handlePull(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	defer r.Body.Close()
	var req PullRequest
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<16)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
		return
	}

	res, err := h.svc.Pull(r.Context(), user, req)
	if err != nil {
		switch {
		case errors.Is(err, ErrPoolRotated):
			writeJSON(w, http.StatusConflict, map[string]any{"error": "GACHA_POOL_ROTATED", "message": "卡池已轮换，未扣费，请确认新机甲后再抽取"})
		case errors.Is(err, ErrPoolNotFound):
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "GACHA_POOL_NOT_FOUND", "message": "卡池不存在"})
		case errors.Is(err, ErrPoolInactive):
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "GACHA_POOL_INACTIVE", "message": "该卡池暂未开放"})
		case errors.Is(err, ErrInvalidPullCount), errors.Is(err, ErrInvalidCostType):
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "GACHA_INVALID_REQUEST", "message": err.Error()})
		case errors.Is(err, ErrInsufficientFunds):
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "GACHA_INSUFFICIENT_FUNDS", "message": err.Error()})
		default:
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "抽卡失败，请稍后重试"})
		}
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) handleHistory(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	limit := 50
	if lStr := r.URL.Query().Get("limit"); lStr != "" {
		if v, err := strconv.Atoi(lStr); err == nil && v > 0 {
			limit = v
		}
	}
	list, err := h.svc.History(r.Context(), user, limit)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "读取抽卡历史失败"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"history": list})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
