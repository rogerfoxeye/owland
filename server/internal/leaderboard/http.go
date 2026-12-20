package leaderboard

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"owland/server/internal/auth"
)

// OptionalUserExtractor 允许排行榜公开访问的同时，为已登录玩家自动解析并返回 myRank。
type OptionalUserExtractor func(r *http.Request) (*auth.User, bool)

// Handler 封装赛季查询与排行榜 HTTP 端点。
type Handler struct {
	svc           *Service
	optionalAuth  OptionalUserExtractor
}

func NewHandler(svc *Service, optionalAuth OptionalUserExtractor) *Handler {
	return &Handler{
		svc:          svc,
		optionalAuth: optionalAuth,
	}
}

// NewOptionalAuthExtractor 基于 auth.Handler 与 auth.Service 构造可选登录解析器（失败时静默视为游客）。
func NewOptionalAuthExtractor(authSvc *auth.Service, authHandler *auth.Handler) OptionalUserExtractor {
	if authSvc == nil || authHandler == nil {
		return nil
	}
	return func(r *http.Request) (*auth.User, bool) {
		if u, ok := auth.UserFromContext(r.Context()); ok {
			return u, true
		}
		tok := authHandler.ExtractToken(r)
		if tok == "" {
			return nil, false
		}
		u, err := authSvc.Authenticate(r.Context(), tok)
		if err != nil || u == nil {
			return nil, false
		}
		return u, true
	}
}

// RegisterRoutes 挂载赛季列表、当前赛季与排行榜路由。
func (h *Handler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/seasons/current", h.handleCurrentSeason)
	mux.HandleFunc("GET /api/seasons", h.handleListSeasons)
	mux.HandleFunc("GET /api/leaderboards", h.handleQueryLeaderboard)
}

func (h *Handler) handleCurrentSeason(w http.ResponseWriter, r *http.Request) {
	season, err := h.svc.CurrentSeason(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "获取当前赛季失败"})
		return
	}
	writeJSON(w, http.StatusOK, season)
}

func (h *Handler) handleListSeasons(w http.ResponseWriter, r *http.Request) {
	seasons, err := h.svc.ListSeasons(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "获取赛季列表失败"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"seasons": seasons})
}

func (h *Handler) handleQueryLeaderboard(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))

	var viewerID int64
	if u, ok := auth.UserFromContext(r.Context()); ok {
		viewerID = u.ID
	} else if h.optionalAuth != nil {
		if u, ok := h.optionalAuth(r); ok {
			viewerID = u.ID
		}
	}

	resp, err := h.svc.QueryLeaderboard(r.Context(), LeaderboardQuery{
		Type:     q.Get("type"),
		SeasonID: q.Get("season"),
		Limit:    limit,
		Offset:   offset,
		ViewerID: viewerID,
	})
	if err != nil {
		switch {
		case errors.Is(err, ErrUnknownBoardType), errors.Is(err, ErrDisabledBoardType):
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_board_type", "message": err.Error()})
		case errors.Is(err, ErrSeasonNotFound):
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "season_not_found", "message": err.Error()})
		default:
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "查询排行榜失败"})
		}
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
