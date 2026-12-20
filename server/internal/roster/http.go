package roster

import (
	"encoding/json"
	"errors"
	"net/http"

	"owland/server/internal/auth"
)

// Handler 封装机库背包查询与出战机甲切换 HTTP 端点。
type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

// RegisterRoutes 挂载机库背包与切换出战机甲路由。
func (h *Handler) RegisterRoutes(mux *http.ServeMux, requireAuth func(http.Handler) http.Handler) {
	mux.Handle("GET /api/bag", requireAuth(http.HandlerFunc(h.handleGetBag)))
	mux.Handle("POST /api/mecha/{id}/select-active", requireAuth(http.HandlerFunc(h.handleSelectActive)))
}

func (h *Handler) handleGetBag(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	bag, err := h.svc.GetBag(r.Context(), user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "获取机库背包失败"})
		return
	}
	writeJSON(w, http.StatusOK, bag)
}

func (h *Handler) handleSelectActive(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	mechaID := r.PathValue("id")
	res, err := h.svc.SelectActive(r.Context(), user.ID, mechaID)
	if err != nil {
		switch {
		case errors.Is(err, ErrMechaNotFound):
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "mecha_not_found", "message": err.Error()})
		case errors.Is(err, ErrMechaNotOwned):
			writeJSON(w, http.StatusForbidden, map[string]any{"error": "mecha_not_owned", "message": err.Error()})
		case errors.Is(err, ErrInvalidInput):
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_input", "message": err.Error()})
		default:
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "切换出战机甲失败"})
		}
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
