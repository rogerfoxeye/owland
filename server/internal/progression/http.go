package progression

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"owland/server/internal/auth"
)

// Handler 封装机甲升级、升星与芯片装卸 HTTP 端点。
type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

// RegisterRoutes 挂载养成路由到 http.ServeMux（需登录鉴权）。
func (h *Handler) RegisterRoutes(mux *http.ServeMux, requireAuth func(http.Handler) http.Handler) {
	mux.Handle("POST /api/mecha/{id}/upgrade", requireAuth(http.HandlerFunc(h.handleUpgrade)))
	mux.Handle("POST /api/mecha/{id}/star-up", requireAuth(http.HandlerFunc(h.handleStarUp)))
	mux.Handle("POST /api/mecha/{id}/equip", requireAuth(http.HandlerFunc(h.handleEquip)))
	mux.Handle("POST /api/chips/{id}/dismantle", requireAuth(http.HandlerFunc(h.handleDismantleChip)))
}

func (h *Handler) handleUpgrade(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	mechaID := r.PathValue("id")
	var req UpgradeRequest
	if r.Body != nil {
		err := decodeJSONOptional(r, &req)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
			return
		}
	}
	if req.TargetLevels == 0 {
		req.TargetLevels = 1
	}

	res, err := h.svc.Upgrade(r.Context(), user.ID, mechaID, req.TargetLevels)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) handleStarUp(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	mechaID := r.PathValue("id")

	res, err := h.svc.StarUp(r.Context(), user.ID, mechaID)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) handleEquip(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	mechaID := r.PathValue("id")
	var req EquipChipRequest
	if err := decodeJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
		return
	}

	res, err := h.svc.EquipChip(r.Context(), user.ID, mechaID, req)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) handleDismantleChip(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	chipID := r.PathValue("id")
	var req struct {
		Quantity *int `json:"quantity"`
	}
	if r.Body != nil {
		if err := decodeJSONOptional(r, &req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
			return
		}
	}
	qty := 1
	if req.Quantity != nil {
		qty = *req.Quantity
	}
	if qty <= 0 || qty > 99 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_input", "message": "分解数量须在 1~99 之间"})
		return
	}
	res, err := h.svc.DismantleChip(r.Context(), user.ID, chipID, qty)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func writeServiceError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrMechaNotOwned):
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "mecha_not_owned", "message": err.Error()})
	case errors.Is(err, ErrMaxLevelReached):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "max_level_reached", "message": err.Error()})
	case errors.Is(err, ErrMaxStarReached):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "max_star_reached", "message": err.Error()})
	case errors.Is(err, ErrInsufficientFunds):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "insufficient_funds", "message": err.Error()})
	case errors.Is(err, ErrInsufficientShards):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "insufficient_shards", "message": err.Error()})
	case errors.Is(err, ErrSlotLocked):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "slot_locked", "message": err.Error()})
	case errors.Is(err, ErrChipNotFound):
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "chip_not_found", "message": err.Error()})
	case errors.Is(err, ErrChipNotOwned):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "chip_not_owned", "message": err.Error()})
	case errors.Is(err, ErrDuplicateChipSlot):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "duplicate_chip_slot", "message": err.Error()})
	case errors.Is(err, ErrInvalidInput):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_input", "message": err.Error()})
	default:
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "机甲养成操作失败"})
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
