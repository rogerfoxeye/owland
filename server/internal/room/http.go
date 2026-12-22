package room

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"owland/server/internal/auth"
)

// Handler 封装局域网友谊房间对决与应援加成的 HTTP + SSE 端点。
type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

// RegisterRoutes 实现 httpapi.ProtectedRouteRegistrar，挂载全部受鉴权保护的房间路由。
func (h *Handler) RegisterRoutes(mux *http.ServeMux, requireAuth func(http.Handler) http.Handler) {
	mux.Handle("GET /api/rooms", requireAuth(http.HandlerFunc(h.handleList)))
	mux.Handle("POST /api/rooms", requireAuth(http.HandlerFunc(h.handleCreate)))
	mux.Handle("POST /api/rooms/{code}/join", requireAuth(http.HandlerFunc(h.handleJoin)))
	mux.Handle("POST /api/rooms/{code}/mecha", requireAuth(http.HandlerFunc(h.handleSwitchMecha)))
	mux.Handle("POST /api/rooms/{code}/ready", requireAuth(http.HandlerFunc(h.handleReady)))
	mux.Handle("POST /api/rooms/{code}/fair-mode", requireAuth(http.HandlerFunc(h.handleFairMode)))
	mux.Handle("POST /api/rooms/{code}/start", requireAuth(http.HandlerFunc(h.handleStart)))
	mux.Handle("POST /api/rooms/{code}/cheer", requireAuth(http.HandlerFunc(h.handleCheer)))
	mux.Handle("POST /api/rooms/{code}/finish", requireAuth(http.HandlerFunc(h.handleFinish)))
	mux.Handle("POST /api/rooms/{code}/leave", requireAuth(http.HandlerFunc(h.handleLeave)))
	mux.Handle("GET /api/rooms/{code}/events", requireAuth(http.HandlerFunc(h.handleEvents)))
}

// RegisterProtectedRoutes 与 RegisterRoutes 等价，便于显式调用。
func (h *Handler) RegisterProtectedRoutes(mux *http.ServeMux, requireAuth func(http.Handler) http.Handler) {
	h.RegisterRoutes(mux, requireAuth)
}

func (h *Handler) handleList(w http.ResponseWriter, r *http.Request) {
	if _, ok := auth.UserFromContext(r.Context()); !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rooms": h.svc.List()})
}

func (h *Handler) handleCreate(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	var req struct {
		MechaID string `json:"mechaId"`
	}
	if err := decodeJSONOptional(w, r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
		return
	}
	view, err := h.svc.Create(r.Context(), user.ID, displayNameForUser(user), req.MechaID)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"room": view})
}

func (h *Handler) handleJoin(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	var req struct {
		MechaID string `json:"mechaId"`
	}
	if err := decodeJSONOptional(w, r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
		return
	}
	view, err := h.svc.Join(r.Context(), r.PathValue("code"), user.ID, displayNameForUser(user), req.MechaID)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"room": view})
}

func (h *Handler) handleSwitchMecha(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	var req struct {
		MechaID string `json:"mechaId"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
		return
	}
	view, err := h.svc.SwitchMecha(r.Context(), r.PathValue("code"), user.ID, displayNameForUser(user), req.MechaID)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"room": view})
}

func (h *Handler) handleReady(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	var req struct {
		Ready bool `json:"ready"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
		return
	}
	view, err := h.svc.SetReady(r.PathValue("code"), user.ID, req.Ready)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"room": view})
}

func (h *Handler) handleFairMode(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	var req struct {
		FairMode *bool `json:"fairMode"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
		return
	}
	if req.FairMode == nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_input", "message": "缺少 fairMode 参数"})
		return
	}
	view, err := h.svc.SetFairMode(r.PathValue("code"), user.ID, *req.FairMode)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"room": view})
}

func (h *Handler) handleStart(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	view, err := h.svc.Start(r.Context(), r.PathValue("code"), user.ID)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"room": view})
}

func (h *Handler) handleCheer(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	var req struct {
		Side string `json:"side"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
		return
	}
	cheer, view, err := h.svc.Cheer(r.PathValue("code"), user.ID, displayNameForUser(user), req.Side)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cheer": cheer, "room": view})
}

func (h *Handler) handleFinish(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	var req FinishRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
		return
	}
	view, err := h.svc.Finish(r.PathValue("code"), user.ID, req)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"room": view})
}

func (h *Handler) handleLeave(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	closed, err := h.svc.Leave(r.PathValue("code"), user.ID)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"closed": closed})
}

func (h *Handler) handleEvents(w http.ResponseWriter, r *http.Request) {
	if _, ok := auth.UserFromContext(r.Context()); !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	code := r.PathValue("code")
	if !IsValidRoomCode(code) {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "room_not_found", "message": ErrRoomNotFound.Error()})
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "stream_unsupported", "message": "当前连接不支持事件流"})
		return
	}

	ch, initial, unsubscribe, err := h.svc.Subscribe(code)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	defer unsubscribe()

	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{})

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	initialBytes, err := json.Marshal(initial)
	if err != nil {
		return
	}
	if _, err := fmt.Fprintf(w, "event: room_state\ndata: %s\n\n", initialBytes); err != nil {
		return
	}
	flusher.Flush()

	keepaliveInterval := h.svc.KeepaliveInterval
	if keepaliveInterval <= 0 {
		keepaliveInterval = SSEKeepaliveInterval
	}
	ticker := time.NewTicker(keepaliveInterval)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case evt, open := <-ch:
			if !open {
				return
			}
			if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", evt.Event, evt.Data); err != nil {
				return
			}
			flusher.Flush()
		case <-ticker.C:
			if _, err := w.Write([]byte(": ping\n\n")); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func displayNameForUser(u *auth.User) string {
	if u == nil {
		return "机师"
	}
	if name := strings.TrimSpace(u.DisplayName); name != "" {
		return name
	}
	if name := strings.TrimSpace(u.Username); name != "" {
		return name
	}
	return fmt.Sprintf("机师%d", u.ID)
}

func writeServiceError(w http.ResponseWriter, err error) {
	var cdErr *CheerCooldownError
	if errors.As(err, &cdErr) {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error":        "cheer_cooldown",
			"message":      cdErr.Error(),
			"retryAfterMs": cdErr.RetryAfterMs,
		})
		return
	}

	switch {
	case errors.Is(err, ErrRoomNotFound):
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "room_not_found", "message": err.Error()})
	case errors.Is(err, ErrRoomFull):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "room_full", "message": err.Error()})
	case errors.Is(err, ErrRoomLimit):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "room_limit", "message": err.Error()})
	case errors.Is(err, ErrMechaNotOwned):
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "mecha_not_owned", "message": err.Error()})
	case errors.Is(err, ErrInvalidMecha):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_mecha", "message": err.Error()})
	case errors.Is(err, ErrNotHost):
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "not_host", "message": err.Error()})
	case errors.Is(err, ErrNotGuest):
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "not_guest", "message": err.Error()})
	case errors.Is(err, ErrNotParticipant):
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "not_participant", "message": err.Error()})
	case errors.Is(err, ErrGuestRequired):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "guest_required", "message": err.Error()})
	case errors.Is(err, ErrInvalidState):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "invalid_state", "message": err.Error()})
	case errors.Is(err, ErrNotFighting):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "room_not_fighting", "message": err.Error()})
	case errors.Is(err, ErrTooFastFinish):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "too_fast_finish", "message": err.Error()})
	case errors.Is(err, ErrInsufficientBattleFuel):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "insufficient_battle_fuel", "message": err.Error()})
	case errors.Is(err, ErrCheerCapped):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "cheer_capped", "message": err.Error()})
	case errors.Is(err, ErrInvalidInput):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_input", "message": err.Error()})
	case errors.Is(err, ErrCodeExhausted):
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "code_exhausted", "message": err.Error()})
	default:
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "房间服务处理失败"})
	}
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	if r.Body == nil {
		return errors.New("empty body")
	}
	defer r.Body.Close()
	return json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(dst)
}

func decodeJSONOptional(w http.ResponseWriter, r *http.Request, dst any) error {
	if r.Body == nil {
		return nil
	}
	defer r.Body.Close()
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(dst)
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
