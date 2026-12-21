package match

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"owland/server/internal/auth"
)

// Handler 封装对局开战与防重放结算 HTTP 端点。
type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

// RegisterRoutes 挂载 /api/match/start 与 /api/match/finish 路由（需登录鉴权）。
func (h *Handler) RegisterRoutes(mux *http.ServeMux, requireAuth func(http.Handler) http.Handler) {
	mux.Handle("POST /api/match/start", requireAuth(http.HandlerFunc(h.handleStart)))
	mux.Handle("POST /api/match/finish", requireAuth(http.HandlerFunc(h.handleFinish)))
}

func (h *Handler) handleStart(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	var req StartRequest
	if r.Body != nil {
		if err := decodeJSONOptional(r, &req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
			return
		}
	}
	res, err := h.svc.Start(r.Context(), user.ID, req)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) handleFinish(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	var req FinishRequest
	if err := decodeJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
		return
	}
	res, err := h.svc.Finish(r.Context(), user.ID, req)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func writeServiceError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrMechaNotOwned):
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "mecha_not_owned", "message": err.Error()})
	case errors.Is(err, ErrInvalidMecha):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_mecha", "message": err.Error()})
	case errors.Is(err, ErrMatchNotFound):
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "match_not_found", "message": err.Error()})
	case errors.Is(err, ErrInvalidTicket):
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "invalid_ticket", "message": err.Error()})
	case errors.Is(err, ErrInsufficientBattleFuel):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "insufficient_battle_fuel", "message": err.Error()})
	case errors.Is(err, ErrMatchAlreadyFinished):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "match_already_finished", "message": err.Error()})
	case errors.Is(err, ErrTicketExpired):
		writeJSON(w, http.StatusGone, map[string]any{"error": "ticket_expired", "message": err.Error()})
	case errors.Is(err, ErrTooFastFinish):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "too_fast_finish", "message": err.Error()})
	case errors.Is(err, ErrStatsOutOfBounds):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "stats_out_of_bounds", "message": err.Error()})
	case errors.Is(err, ErrInvalidInput):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_input", "message": err.Error()})
	default:
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "对局处理失败"})
	}
}

func decodeJSON(r *http.Request, dst any) error {
	defer r.Body.Close()
	return json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(dst)
}

func decodeJSONOptional(r *http.Request, dst any) error {
	defer r.Body.Close()
	err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(dst)
	if errors.Is(err, io.EOF) {
		return nil
	}
	return err
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
