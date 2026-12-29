package quiz

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"

	"owland/server/internal/auth"
)

type Handler struct {
	svc   *Service
	rooms *VocabRoomHub
}

func NewHandler(svc *Service) *Handler {
	return &Handler{
		svc:   svc,
		rooms: NewVocabRoomHub(svc),
	}
}

// RoomHub 返回《单词侏罗纪》联机房间控制器，供启动清理与优雅退出使用。
func (h *Handler) RoomHub() *VocabRoomHub {
	return h.rooms
}

// RegisterRoutes 注册答题、宝箱与管理员题库重载全部 HTTP 端点。
func (h *Handler) RegisterRoutes(mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	mux.Handle("GET /api/quiz/state", authMW(http.HandlerFunc(h.handleState)))
	mux.Handle("POST /api/quiz/next", authMW(http.HandlerFunc(h.handleNext)))
	mux.Handle("GET /api/quiz/next", authMW(http.HandlerFunc(h.handleNext)))
	mux.Handle("POST /api/quiz/submit", authMW(http.HandlerFunc(h.handleSubmit)))
	mux.Handle("GET /api/quiz/chests", authMW(http.HandlerFunc(h.handleListChests)))
	mux.Handle("POST /api/quiz/chests/{id}/open", authMW(http.HandlerFunc(h.handleOpenChest)))
	mux.Handle("GET /api/vocab/overview", authMW(http.HandlerFunc(h.handleVocabOverview)))
	mux.Handle("GET /api/vocab/battle-deck", authMW(http.HandlerFunc(h.handleVocabBattleDeck)))
	mux.Handle("POST /api/vocab/battle-result", authMW(http.HandlerFunc(h.handleVocabBattleResult)))
	mux.Handle("GET /api/vocab/rooms", authMW(http.HandlerFunc(h.handleVocabRoomList)))
	mux.Handle("POST /api/vocab/rooms", authMW(http.HandlerFunc(h.handleVocabRoomCreate)))
	mux.Handle("POST /api/vocab/rooms/{code}/join", authMW(http.HandlerFunc(h.handleVocabRoomJoin)))
	mux.Handle("POST /api/vocab/rooms/{code}/config", authMW(http.HandlerFunc(h.handleVocabRoomConfig)))
	mux.Handle("POST /api/vocab/rooms/{code}/ready", authMW(http.HandlerFunc(h.handleVocabRoomReady)))
	mux.Handle("POST /api/vocab/rooms/{code}/start", authMW(http.HandlerFunc(h.handleVocabRoomStart)))
	mux.Handle("POST /api/vocab/rooms/{code}/action", authMW(http.HandlerFunc(h.handleVocabRoomAction)))
	mux.Handle("POST /api/vocab/rooms/{code}/rematch", authMW(http.HandlerFunc(h.handleVocabRoomRematch)))
	mux.Handle("POST /api/vocab/rooms/{code}/leave", authMW(http.HandlerFunc(h.handleVocabRoomLeave)))
	mux.Handle("GET /api/vocab/rooms/{code}/events", authMW(http.HandlerFunc(h.handleVocabRoomEvents)))
	mux.Handle("POST /api/admin/quiz/reload", authMW(http.HandlerFunc(h.handleAdminReload)))
}

func (h *Handler) handleState(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	st, err := h.svc.GetState(r.Context(), user)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "读取答题状态失败"})
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (h *Handler) handleNext(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	subject := r.URL.Query().Get("subject")
	topic := r.URL.Query().Get("topic")
	if r.Method == http.MethodPost && r.Body != nil {
		var req NextRequest
		if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<16)).Decode(&req); err == nil && req.Subject != "" {
			subject = req.Subject
			topic = req.Topic
		}
	}

	payload, err := h.svc.nextQuestion(r.Context(), user, subject, topic)
	if err != nil {
		var cdErr *CooldownError
		var dlErr *DailyLimitError
		switch {
		case errors.As(err, &dlErr):
			dayText := "周一至周五"
			if dlErr.IsWeekend {
				dayText = "周末"
			}
			writeJSON(w, http.StatusForbidden, map[string]any{
				"error":          "QUIZ_DAILY_LIMIT_REACHED",
				"message":        fmt.Sprintf("今日（%s）常规答题已满 %d 题，常规科目已锁定，请前往纯学专项（单词 / 英语语法 / 数学专项）继续巩固！", dayText, dlErr.DailyLimit),
				"daily_answered": dlErr.AnsweredCount,
				"daily_limit":    dlErr.DailyLimit,
				"is_weekend":     dlErr.IsWeekend,
			})
		case errors.As(err, &cdErr):
			writeJSON(w, http.StatusTooManyRequests, map[string]any{
				"error":             "QUIZ_COOLDOWN_ACTIVE",
				"message":           "冷静充能中，稍等片刻再继续答题哦~",
				"retry_after_ms":    cdErr.RetryAfterMs,
				"cooldown_until_ms": cdErr.CooldownUntilMs,
			})
		case errors.Is(err, ErrNoQuestionsForGrade):
			writeJSON(w, http.StatusNotFound, map[string]any{
				"error":   "NO_QUESTIONS_FOR_GRADE",
				"message": err.Error(),
			})
		case errors.Is(err, ErrInvalidPayload):
			writeJSON(w, http.StatusBadRequest, map[string]any{
				"error":   "QUIZ_INVALID_PAYLOAD",
				"message": err.Error(),
			})
		default:
			writeJSON(w, http.StatusInternalServerError, map[string]any{
				"error":   "internal_error",
				"message": "抽题失败，请稍后重试",
			})
		}
		return
	}
	writeJSON(w, http.StatusOK, payload)
}

func (h *Handler) handleSubmit(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	defer r.Body.Close()
	var req SubmitRequest
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<16)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "QUIZ_INVALID_PAYLOAD",
			"message": "提交数据格式不正确",
		})
		return
	}

	resp, err := h.svc.SubmitAnswer(r.Context(), user, req)
	if err != nil {
		var cdErr *CooldownError
		var dlErr *DailyLimitError
		switch {
		case errors.As(err, &dlErr):
			dayText := "周一至周五"
			if dlErr.IsWeekend {
				dayText = "周末"
			}
			writeJSON(w, http.StatusForbidden, map[string]any{
				"error":          "QUIZ_DAILY_LIMIT_REACHED",
				"message":        fmt.Sprintf("今日（%s）常规答题已满 %d 题，常规科目已锁定，请前往纯学专项（单词 / 英语语法 / 数学专项）继续巩固！", dayText, dlErr.DailyLimit),
				"daily_answered": dlErr.AnsweredCount,
				"daily_limit":    dlErr.DailyLimit,
				"is_weekend":     dlErr.IsWeekend,
			})
		case errors.As(err, &cdErr):
			writeJSON(w, http.StatusTooManyRequests, map[string]any{
				"error":           "QUIZ_COOLDOWN_ACTIVE",
				"message":         "冷静充能中，稍等几秒再提交哦！",
				"retryAfterMs":    cdErr.RetryAfterMs,
				"cooldownUntilMs": cdErr.CooldownUntilMs,
			})
		case errors.Is(err, ErrInstanceConsumed):
			writeJSON(w, http.StatusConflict, map[string]any{
				"error":   "QUIZ_INSTANCE_CONSUMED",
				"message": "这道题已经提交过啦，点击下一题继续挑战吧！",
			})
		case errors.Is(err, ErrInstanceNotFound):
			writeJSON(w, http.StatusNotFound, map[string]any{
				"error":   "QUIZ_INSTANCE_NOT_FOUND",
				"message": "答题实例不存在",
			})
		case errors.Is(err, ErrInvalidPayload):
			writeJSON(w, http.StatusBadRequest, map[string]any{
				"error":   "QUIZ_INVALID_PAYLOAD",
				"message": err.Error(),
			})
		default:
			writeJSON(w, http.StatusInternalServerError, map[string]any{
				"error":   "internal_error",
				"message": "判题失败，请稍后重试",
			})
		}
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleListChests(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	chests, err := h.svc.ListChests(r.Context(), user)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "查询宝箱列表失败"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"chests": chests})
}

func (h *Handler) handleOpenChest(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	idStr := r.PathValue("id")
	chestID, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || chestID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_chest_id", "message": "宝箱编号无效"})
		return
	}
	res, err := h.svc.OpenChest(r.Context(), user, chestID)
	if err != nil {
		switch {
		case errors.Is(err, ErrChestNotFound):
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "CHEST_NOT_FOUND", "message": "宝箱不存在"})
		case errors.Is(err, ErrChestAlreadyOpened):
			writeJSON(w, http.StatusConflict, map[string]any{"error": "CHEST_ALREADY_OPENED", "message": "该宝箱已经开启过啦"})
		default:
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "开启宝箱失败"})
		}
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) handleVocabOverview(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	unitOrder := 0
	if raw := r.URL.Query().Get("unit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 0 || parsed > 100 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "QUIZ_INVALID_PAYLOAD", "message": "unit 参数须为 0~100 的整数"})
			return
		}
		unitOrder = parsed
	}
	overview, err := h.svc.GetVocabOverview(r.Context(), user.ID, unitOrder)
	if err != nil {
		if errors.Is(err, ErrInvalidPayload) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "QUIZ_INVALID_PAYLOAD", "message": err.Error()})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "读取词汇进度失败"})
		return
	}
	writeJSON(w, http.StatusOK, overview)
}

func (h *Handler) handleVocabBattleDeck(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	unitOrder := 0
	if raw := r.URL.Query().Get("unit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 0 || parsed > 100 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "QUIZ_INVALID_PAYLOAD", "message": "unit 参数须为 0~100 的整数"})
			return
		}
		unitOrder = parsed
	}
	count := vocabBattleDefaultDeckSize
	if raw := r.URL.Query().Get("count"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > 500 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "QUIZ_INVALID_PAYLOAD", "message": "count 参数须为 1~500 的整数"})
			return
		}
		count = parsed
	}
	deck, err := h.svc.GetVocabBattleDeck(r.Context(), user.ID, unitOrder, count)
	if err != nil {
		if errors.Is(err, ErrInvalidPayload) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "QUIZ_INVALID_PAYLOAD", "message": err.Error()})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "加载单词对战词包失败"})
		return
	}
	writeJSON(w, http.StatusOK, deck)
}

func (h *Handler) handleVocabBattleResult(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	defer r.Body.Close()
	var req VocabBattleResultRequest
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<17)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "QUIZ_INVALID_PAYLOAD",
			"message": "提交数据格式不正确",
		})
		return
	}
	res, err := h.svc.SubmitVocabBattleResult(r.Context(), user.ID, req)
	if err != nil {
		if errors.Is(err, ErrInvalidPayload) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "QUIZ_INVALID_PAYLOAD", "message": err.Error()})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "同步词汇对战进度失败"})
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) handleAdminReload(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	hash, count, err := h.svc.ReloadQuizBank(user)
	if err != nil {
		if errors.Is(err, ErrAdminOnly) {
			writeJSON(w, http.StatusForbidden, map[string]any{"error": "ADMIN_ONLY", "message": "仅管理员可热重载题库"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "RELOAD_FAILED", "message": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"catalogHash":   hash,
		"questionCount": count,
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
