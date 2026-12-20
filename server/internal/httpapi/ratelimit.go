package httpapi

import (
	"math"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// RateLimitTier 描述某一类路由的令牌桶限流参数。
type RateLimitTier struct {
	Name   string
	Rate   float64 // 每秒补充令牌数
	Burst  float64 // 桶最大容量
}

type bucket struct {
	tokens   float64
	lastRef  time.Time
	lastSeen time.Time
}

// RateLimiter 提供分级内存 Token Bucket 限流，定期惰性回收过期桶防止内存增长。
type RateLimiter struct {
	mu      sync.Mutex
	buckets map[string]*bucket
	tiers   map[string]RateLimitTier
	now     func() time.Time
	lastGC  time.Time
}

// DefaultRateLimiter 返回适配全站的三档安全限流器：auth 严格 / write 中等 / read 宽松。
func DefaultRateLimiter() *RateLimiter {
	return NewRateLimiter(map[string]RateLimitTier{
		"auth":  {Name: "auth", Rate: 0.5, Burst: 10},
		"write": {Name: "write", Rate: 6.0, Burst: 30},
		"read":  {Name: "read", Rate: 25.0, Burst: 100},
	})
}

func NewRateLimiter(tiers map[string]RateLimitTier) *RateLimiter {
	cp := make(map[string]RateLimitTier, len(tiers))
	for k, v := range tiers {
		cp[k] = v
	}
	return &RateLimiter{
		buckets: make(map[string]*bucket),
		tiers:   cp,
		now:     time.Now,
		lastGC:  time.Now(),
	}
}

// Allow 检查指定档位和主体键（如 IP）是否放行，不放行时返回建议等待秒数。
func (rl *RateLimiter) Allow(tierName, subjectKey string) (allowed bool, retryAfterSec int) {
	if rl == nil {
		return true, 0
	}
	tier, ok := rl.tiers[tierName]
	if !ok || tier.Rate <= 0 || tier.Burst <= 0 {
		return true, 0
	}

	now := rl.now()
	fullKey := tierName + ":" + subjectKey

	rl.mu.Lock()
	defer rl.mu.Unlock()

	// 每 5 分钟惰性清理 10 分钟未活跃的桶，防止长运行内存泄漏
	if now.Sub(rl.lastGC) >= 5*time.Minute {
		for k, b := range rl.buckets {
			if now.Sub(b.lastSeen) > 10*time.Minute {
				delete(rl.buckets, k)
			}
		}
		rl.lastGC = now
	}

	b, exists := rl.buckets[fullKey]
	if !exists {
		rl.buckets[fullKey] = &bucket{
			tokens:   tier.Burst - 1,
			lastRef:  now,
			lastSeen: now,
		}
		return true, 0
	}

	elapsed := now.Sub(b.lastRef).Seconds()
	if elapsed > 0 {
		b.tokens = math.Min(tier.Burst, b.tokens+elapsed*tier.Rate)
		b.lastRef = now
	}
	b.lastSeen = now

	if b.tokens >= 1.0 {
		b.tokens -= 1.0
		return true, 0
	}

	need := 1.0 - b.tokens
	wait := int(math.Ceil(need / tier.Rate))
	if wait < 1 {
		wait = 1
	}
	return false, wait
}

// Middleware 按路径与 HTTP 方法自动匹配限流档位（静态资源与健康检查不限流）。
func (rl *RateLimiter) Middleware(next http.Handler) http.Handler {
	if rl == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		if !strings.HasPrefix(path, "/api/") || path == "/api/health" || r.Method == http.MethodOptions {
			next.ServeHTTP(w, r)
			return
		}

		tier := classifyTier(r.Method, path)
		subject := clientIP(r)
		if ok, retry := rl.Allow(tier, subject); !ok {
			w.Header().Set("Retry-After", strconv.Itoa(retry))
			WriteError(w, http.StatusTooManyRequests, "rate_limited", "请求过于频繁，请稍后再试")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func classifyTier(method, path string) string {
	if path == "/api/auth/login" || path == "/api/auth/register" {
		return "auth"
	}
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return "write"
	default:
		return "read"
	}
}

func clientIP(r *http.Request) string {
	// 仅在显式配置可信反向代理时才信任 X-Forwarded-For / X-Real-IP，防伪造请求头绕过限流
	if strings.EqualFold(strings.TrimSpace(os.Getenv("OWLAND_TRUST_PROXY")), "true") {
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			if idx := strings.Index(xff, ","); idx > 0 {
				xff = xff[:idx]
			}
			if ip := strings.TrimSpace(xff); ip != "" {
				return ip
			}
		}
		if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
			return xri
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	if r.RemoteAddr != "" {
		return r.RemoteAddr
	}
	return "unknown"
}
