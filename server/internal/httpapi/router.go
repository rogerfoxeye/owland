package httpapi

import (
	"log"
	"net/http"
	"net/url"
	"runtime/debug"
	"strings"
	"time"

	"owland/server/internal/auth"
	"owland/server/internal/catalog"
	"owland/server/internal/leaderboard"
	"owland/server/internal/match"
	"owland/server/internal/progression"
	"owland/server/internal/roster"
)

// RouteRegistrar 表示可直接挂载公开/自鉴权路由的模块处理器（如 auth、leaderboard）。
type RouteRegistrar interface {
	RegisterRoutes(mux *http.ServeMux)
}

// ProtectedRouteRegistrar 表示依赖 RequireAuth 中间件挂载路由的业务处理器（如 roster、progression、match、quiz、gacha）。
type ProtectedRouteRegistrar interface {
	RegisterRoutes(mux *http.ServeMux, requireAuth func(http.Handler) http.Handler)
}

// RouterDeps 聚合全站所有领域处理器与基础中间件配置，供 Stage 3 main.go 一次性装配。
type RouterDeps struct {
	Catalog                  *catalog.Store
	Auth                     *auth.Handler
	Roster                   *roster.Handler
	Progression              *progression.Handler
	Match                    *match.Handler
	Leaderboard              *leaderboard.Handler
	ExtraRegistrars          []RouteRegistrar
	ExtraProtectedRegistrars []ProtectedRouteRegistrar

	WebDir         string
	CookieName     string
	AllowedOrigins []string
	RateLimiter    *RateLimiter
	StartedAt      time.Time
}

// NewRouter 装配全站路由、健康检查、目录接口、静态 SPA 与 Recover/CORS+CSRF/TokenBucket 中间件链。
func NewRouter(deps RouterDeps) http.Handler {
	mux := http.NewServeMux()
	startedAt := deps.StartedAt
	if startedAt.IsZero() {
		startedAt = time.Now()
	}
	cookieName := deps.CookieName
	if cookieName == "" {
		cookieName = "owland_session"
	}

	// 1. 健康检查与公共只读目录
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		catalogHash := ""
		if deps.Catalog != nil {
			catalogHash = deps.Catalog.Snapshot().CatalogHash
		}
		WriteJSON(w, http.StatusOK, map[string]any{
			"status":      "ok",
			"uptimeSec":   int64(time.Since(startedAt).Seconds()),
			"catalogHash": catalogHash,
			"timestampMs": time.Now().UnixMilli(),
		})
	})

	if deps.Catalog != nil {
		mux.HandleFunc("GET /api/catalog", func(w http.ResponseWriter, r *http.Request) {
			WriteJSON(w, http.StatusOK, deps.Catalog.PublicPayload())
		})
	}

	// 2. 鉴权中间件桥接
	requireAuth := func(next http.Handler) http.Handler {
		if deps.Auth != nil {
			return deps.Auth.RequireAuth(next)
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			WriteError(w, http.StatusUnauthorized, "unauthorized", "鉴权服务未启用")
		})
	}

	// 3. 挂载各业务模块路由
	if deps.Auth != nil {
		deps.Auth.RegisterRoutes(mux)
	}
	if deps.Roster != nil {
		deps.Roster.RegisterRoutes(mux, requireAuth)
	}
	if deps.Progression != nil {
		deps.Progression.RegisterRoutes(mux, requireAuth)
	}
	if deps.Match != nil {
		deps.Match.RegisterRoutes(mux, requireAuth)
	}
	if deps.Leaderboard != nil {
		deps.Leaderboard.RegisterRoutes(mux)
	}
	for _, reg := range deps.ExtraRegistrars {
		if reg != nil {
			reg.RegisterRoutes(mux)
		}
	}
	for _, reg := range deps.ExtraProtectedRegistrars {
		if reg != nil {
			reg.RegisterRoutes(mux, requireAuth)
		}
	}

	// 4. 未匹配 /api/* 统一 JSON 404，其余交由 dist/ SPA 回退托管
	if strings.TrimSpace(deps.WebDir) != "" {
		mux.Handle("/", NewSPAHandler(deps.WebDir))
	} else {
		mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
			WriteError(w, http.StatusNotFound, "not_found", "API 端点不存在")
		})
	}

	// 5. 外层中间件链：Recover -> CORS + CSRF -> Tiered RateLimiter -> mux
	rl := deps.RateLimiter
	if rl == nil {
		rl = DefaultRateLimiter()
	}

	var handler http.Handler = mux
	handler = rl.Middleware(handler)
	handler = corsAndCSRFMiddleware(cookieName, deps.AllowedOrigins, handler)
	handler = recoverMiddleware(handler)
	return handler
}

func recoverMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("[httpapi] panic recovered on %s %s: %v\n%s", r.Method, r.URL.Path, rec, debug.Stack())
				WriteError(w, http.StatusInternalServerError, "internal_error", "服务端内部异常，请稍后重试")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// corsAndCSRFMiddleware 处理本地开发跨域预检，并对基于 Cookie 鉴权的写请求严格校验 Origin / Referer 防 CSRF。
func corsAndCSRFMiddleware(cookieName string, allowedOrigins []string, next http.Handler) http.Handler {
	allowedSet := make(map[string]bool, len(allowedOrigins))
	for _, o := range allowedOrigins {
		trimmed := strings.TrimRight(strings.TrimSpace(o), "/")
		if trimmed != "" {
			allowedSet[strings.ToLower(trimmed)] = true
		}
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := strings.TrimRight(strings.TrimSpace(r.Header.Get("Origin")), "/")
		if origin != "" && isOriginAllowed(origin, r.Host, allowedSet) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		}

		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}

		// 对携带会话 Cookie 且未走 Bearer Token 的写请求执行 CSRF Origin/Referer 校验
		if isMutatingMethod(r.Method) && strings.HasPrefix(r.URL.Path, "/api/") {
			hasBearer := strings.HasPrefix(strings.ToLower(strings.TrimSpace(r.Header.Get("Authorization"))), "bearer ")
			_, cookieErr := r.Cookie(cookieName)
			if !hasBearer && cookieErr == nil {
				if !verifyCSRFOriginOrReferer(r, allowedSet) {
					WriteError(w, http.StatusForbidden, "csrf_rejected", "跨站写请求来源校验未通过")
					return
				}
			}
		}

		next.ServeHTTP(w, r)
	})
}

func isMutatingMethod(method string) bool {
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	default:
		return false
	}
}

func verifyCSRFOriginOrReferer(r *http.Request, allowedSet map[string]bool) bool {
	if origin := strings.TrimRight(strings.TrimSpace(r.Header.Get("Origin")), "/"); origin != "" {
		return isOriginAllowed(origin, r.Host, allowedSet)
	}
	if referer := strings.TrimSpace(r.Header.Get("Referer")); referer != "" {
		u, err := url.Parse(referer)
		if err != nil || u.Scheme == "" || u.Host == "" {
			return false
		}
		refOrigin := strings.ToLower(u.Scheme + "://" + u.Host)
		return isOriginAllowed(refOrigin, r.Host, allowedSet)
	}
	// 无 Origin 与 Referer 的 Cookie 写请求一律拒绝防 CSRF
	return false
}

func isOriginAllowed(origin, reqHost string, allowedSet map[string]bool) bool {
	lower := strings.ToLower(origin)
	if allowedSet[lower] {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	if reqHost != "" && strings.EqualFold(u.Host, reqHost) {
		return true
	}
	hostname := strings.ToLower(u.Hostname())
	// 允许本地开发环境 localhost / 127.0.0.1 端口联调（如 Vite :5173 -> Go :18947）
	return hostname == "localhost" || hostname == "127.0.0.1"
}
