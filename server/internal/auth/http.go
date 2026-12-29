package auth

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"owland/server/internal/config"
)

type contextKey string

const (
	userContextKey  contextKey = "owland_auth_user"
	tokenContextKey contextKey = "owland_auth_token"
)

// UserFromContext 从请求上下文读取当前已认证玩家。
func UserFromContext(ctx context.Context) (*User, bool) {
	u, ok := ctx.Value(userContextKey).(*User)
	return u, ok && u != nil
}

// TokenFromContext 从请求上下文读取当前会话原始令牌（供 logout 使用）。
func TokenFromContext(ctx context.Context) string {
	t, _ := ctx.Value(tokenContextKey).(string)
	return t
}

// Handler 封装注册/登录/登出/查询当前用户 HTTP 端点与双通道鉴权中间件。
type Handler struct {
	svc          *Service
	cookieName   string
	cookieSecure bool
	sessionTTL   time.Duration
}

func NewHandler(svc *Service, cookieName string, cookieSecure bool, sessionTTL time.Duration) *Handler {
	if cookieName == "" {
		cookieName = "owland_session"
	}
	if sessionTTL <= 0 {
		sessionTTL = config.DefaultSessionTTL
	}
	return &Handler{
		svc:          svc,
		cookieName:   cookieName,
		cookieSecure: cookieSecure,
		sessionTTL:   sessionTTL,
	}
}

// RegisterRoutes 挂载全部 /api/auth/* 端点到标准库 http.ServeMux（Go 1.22+ 方法路由）。
func (h *Handler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/auth/register", h.handleRegister)
	mux.HandleFunc("POST /api/auth/login", h.handleLogin)
	mux.HandleFunc("POST /api/auth/logout", h.handleLogout)
	mux.Handle("GET /api/auth/me", h.RequireAuth(http.HandlerFunc(h.handleMe)))
	mux.Handle("PATCH /api/auth/grade", h.RequireAuth(http.HandlerFunc(h.handleUpdateGrade)))
}

// ExtractToken 同时支持 Authorization: Bearer 与 HttpOnly Cookie 双通道鉴权。
func (h *Handler) ExtractToken(r *http.Request) string {
	if authHeader := strings.TrimSpace(r.Header.Get("Authorization")); authHeader != "" {
		if len(authHeader) > 7 && strings.EqualFold(authHeader[:7], "Bearer ") {
			if tok := strings.TrimSpace(authHeader[7:]); tok != "" {
				return tok
			}
		}
	}
	if c, err := r.Cookie(h.cookieName); err == nil && strings.TrimSpace(c.Value) != "" {
		return strings.TrimSpace(c.Value)
	}
	return ""
}

// RequireAuth 校验会话令牌并将 *User 写入请求上下文。
func (h *Handler) RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := h.ExtractToken(r)
		user, err := h.svc.Authenticate(r.Context(), token)
		if err != nil {
			if !errors.Is(err, ErrUnauthorized) {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "暂时无法验证登录状态，请稍后重试"})
				return
			}
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"error":   "unauthorized",
				"message": "请先登录账号",
			})
			return
		}
		if cookie, err := r.Cookie(h.cookieName); err == nil && cookie.Value == token {
			h.setSessionCookie(w, token)
		}
		ctx := context.WithValue(r.Context(), userContextKey, user)
		ctx = context.WithValue(ctx, tokenContextKey, token)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (h *Handler) handleRegister(w http.ResponseWriter, r *http.Request) {
	var req RegisterRequest
	if err := decodeJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "invalid_json",
			"message": "请求体格式不正确",
		})
		return
	}

	res, err := h.svc.Register(r.Context(), req, r.UserAgent())
	if err != nil {
		switch {
		case errors.Is(err, ErrDisplayNameTaken):
			writeJSON(w, http.StatusConflict, map[string]any{"error": "display_name_taken", "message": err.Error()})
		case errors.Is(err, ErrUsernameTaken):
			writeJSON(w, http.StatusConflict, map[string]any{"error": "username_taken", "message": err.Error()})
		case errors.Is(err, ErrInvalidInput), errors.Is(err, ErrInvalidGrade):
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_input", "message": err.Error()})
		default:
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "注册失败，请稍后重试"})
		}
		return
	}

	h.setSessionCookie(w, res.Token)
	writeJSON(w, http.StatusCreated, res)
}

func (h *Handler) handleLogin(w http.ResponseWriter, r *http.Request) {
	var req LoginRequest
	if err := decodeJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "invalid_json",
			"message": "请求体格式不正确",
		})
		return
	}

	res, err := h.svc.Login(r.Context(), req, r.UserAgent())
	if err != nil {
		if errors.Is(err, ErrInvalidCredential) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "invalid_credentials", "message": err.Error()})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "登录失败，请稍后重试"})
		return
	}

	h.setSessionCookie(w, res.Token)
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) handleLogout(w http.ResponseWriter, r *http.Request) {
	token := h.ExtractToken(r)
	if token != "" {
		if err := h.svc.Logout(r.Context(), token); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "退出登录失败，请重试"})
			return
		}
	}
	h.clearSessionCookie(w)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (h *Handler) handleMe(w http.ResponseWriter, r *http.Request) {
	user, ok := UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	resp, err := h.svc.BuildMeResponse(r.Context(), user)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "获取用户信息失败"})
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleUpdateGrade(w http.ResponseWriter, r *http.Request) {
	user, ok := UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	var req UpdateGradeRequest
	if err := decodeJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_json", "message": "请求体格式不正确"})
		return
	}
	updated, err := h.svc.UpdateGrade(r.Context(), user.ID, req)
	if err != nil {
		if errors.Is(err, ErrInvalidGrade) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_grade", "message": err.Error()})
			return
		}
		if errors.Is(err, ErrInvalidInput) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_input", "message": err.Error()})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "更新年级失败"})
		return
	}
	resp, err := h.svc.BuildMeResponse(r.Context(), updated)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "获取用户信息失败"})
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) setSessionCookie(w http.ResponseWriter, rawToken string) {
	http.SetCookie(w, &http.Cookie{
		Name:     h.cookieName,
		Value:    rawToken,
		Path:     "/",
		HttpOnly: true,
		Secure:   h.cookieSecure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(h.sessionTTL.Seconds()),
	})
}

func (h *Handler) clearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     h.cookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   h.cookieSecure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
}

func decodeJSON(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20))
	return dec.Decode(dst)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
