package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"owland/server/internal/auth"
	"owland/server/internal/catalog"
	"owland/server/internal/db"
	"owland/server/internal/leaderboard"
	"owland/server/internal/match"
	"owland/server/internal/progression"
	"owland/server/internal/roster"
)

type panicRegistrar struct{}

func (panicRegistrar) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/test-panic", func(w http.ResponseWriter, r *http.Request) {
		panic("boom")
	})
}

func TestRouterMiddlewareHealthCSRFStaticAndIntegration(t *testing.T) {
	ctx := context.Background()
	dataDir := filepath.Join("..", "..", "..", "data")
	cat, err := catalog.Load(dataDir)
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	sqlDB, err := db.Open(ctx, ":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.Migrate(ctx, sqlDB); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	tmpWeb := t.TempDir()
	_ = os.WriteFile(filepath.Join(tmpWeb, "index.html"), []byte("<html><body>IRON CLASH SPA</body></html>"), 0o644)
	_ = os.MkdirAll(filepath.Join(tmpWeb, "assets"), 0o755)
	_ = os.WriteFile(filepath.Join(tmpWeb, "assets", "app.js"), []byte("console.log('ok');"), 0o644)

	authSvc := auth.NewService(sqlDB, cat, 24*time.Hour, 4)
	authH := auth.NewHandler(authSvc, "owland_session", false, 24*time.Hour)
	rosterSvc := roster.NewService(sqlDB, cat)
	progSvc := progression.NewService(sqlDB, cat)
	matchSvc := match.NewService(sqlDB, cat)
	lbSvc := leaderboard.NewService(sqlDB, cat)

	rl := NewRateLimiter(map[string]RateLimitTier{
		"auth":  {Name: "auth", Rate: 1, Burst: 2},
		"write": {Name: "write", Rate: 10, Burst: 10},
		"read":  {Name: "read", Rate: 50, Burst: 50},
	})

	router := NewRouter(RouterDeps{
		Catalog:         cat,
		Auth:            authH,
		Roster:          roster.NewHandler(rosterSvc),
		Progression:     progression.NewHandler(progSvc),
		Match:           match.NewHandler(matchSvc),
		Leaderboard:     leaderboard.NewHandler(lbSvc, leaderboard.NewOptionalAuthExtractor(authSvc, authH)),
		ExtraRegistrars: []RouteRegistrar{panicRegistrar{}},
		WebDir:          tmpWeb,
		CookieName:      "owland_session",
		RateLimiter:     rl,
	})

	// 1. GET /api/health
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"status":"ok"`) {
		t.Fatalf("unexpected health response: %d %s", rec.Code, rec.Body.String())
	}

	// 2. Panic recovery
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/test-panic", nil))
	if rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), `"internal_error"`) {
		t.Fatalf("expected 500 JSON from panic recover, got %d %s", rec.Code, rec.Body.String())
	}

	// 3. Static asset + SPA fallback
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/app.js", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable asset, got %d %s", rec.Code, rec.Header().Get("Cache-Control"))
	}
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/hangar/mecha/valkyrie", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "IRON CLASH SPA") {
		t.Fatalf("expected SPA index.html fallback, got %d %s", rec.Code, rec.Body.String())
	}

	// 4. Register via HTTP, then verify Cookie CSRF protection blocks evil Origin and allows same-origin
	regBody, _ := json.Marshal(map[string]any{
		"username":    "http_pilot",
		"password":    "secret123",
		"displayName": "路由机师",
	})
	rec = httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/auth/register", bytes.NewReader(regBody))
	req.RemoteAddr = "127.0.0.1:50001"
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("register failed: %d %s", rec.Code, rec.Body.String())
	}
	var sessionCookie *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if c.Name == "owland_session" {
			sessionCookie = c
		}
	}
	if sessionCookie == nil {
		t.Fatalf("expected session cookie on register")
	}

	// Evil origin Cookie write -> 403 csrf_rejected
	rec = httptest.NewRecorder()
	evilReq := httptest.NewRequest(http.MethodPost, "/api/mecha/valkyrie/upgrade", strings.NewReader(`{"targetLevels":1}`))
	evilReq.Host = "127.0.0.1:18947"
	evilReq.Header.Set("Origin", "https://evil.example.com")
	evilReq.AddCookie(sessionCookie)
	router.ServeHTTP(rec, evilReq)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 CSRF rejection for evil origin, got %d %s", rec.Code, rec.Body.String())
	}

	// Valid same-origin Cookie write -> 200 OK
	rec = httptest.NewRecorder()
	goodReq := httptest.NewRequest(http.MethodPost, "/api/mecha/valkyrie/upgrade", strings.NewReader(`{"targetLevels":1}`))
	goodReq.Host = "127.0.0.1:18947"
	goodReq.Header.Set("Origin", "http://127.0.0.1:18947")
	goodReq.AddCookie(sessionCookie)
	router.ServeHTTP(rec, goodReq)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 upgrade with valid same-origin cookie, got %d %s", rec.Code, rec.Body.String())
	}

	// 5. GET /api/bag & GET /api/leaderboards?type=wins
	rec = httptest.NewRecorder()
	bagReq := httptest.NewRequest(http.MethodGet, "/api/bag", nil)
	bagReq.AddCookie(sessionCookie)
	router.ServeHTTP(rec, bagReq)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"activeMechaId":"valkyrie"`) {
		t.Fatalf("expected /api/bag ok, got %d %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	lbReq := httptest.NewRequest(http.MethodGet, "/api/leaderboards?type=wins&season=current", nil)
	lbReq.AddCookie(sessionCookie)
	router.ServeHTTP(rec, lbReq)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"myRank":1`) {
		t.Fatalf("expected /api/leaderboards with myRank=1, got %d %s", rec.Code, rec.Body.String())
	}

	// 6. Token bucket rate limit on /api/auth/login (burst=2, 3rd rapid call -> 429)
	for attempt := 1; attempt <= 3; attempt++ {
		rec = httptest.NewRecorder()
		lreq := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(`{"username":"x","password":"y"}`))
		lreq.RemoteAddr = "10.0.0.9:12345"
		router.ServeHTTP(rec, lreq)
		if attempt == 3 && rec.Code != http.StatusTooManyRequests {
			t.Fatalf("expected 429 on 3rd rapid auth attempt, got %d", rec.Code)
		}
	}
}
