package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os/signal"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata"

	"owland/server/internal/auth"
	"owland/server/internal/catalog"
	"owland/server/internal/config"
	"owland/server/internal/db"
	"owland/server/internal/gacha"
	"owland/server/internal/httpapi"
	"owland/server/internal/leaderboard"
	"owland/server/internal/match"
	"owland/server/internal/progression"
	"owland/server/internal/quiz"
	"owland/server/internal/room"
	"owland/server/internal/roster"
)

func main() {
	startedAt := time.Now()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	cfg := config.Load()

	// 1. 数据库初始化与迁移
	sqlDB, err := db.Open(ctx, cfg.DBPath)
	if err != nil {
		log.Fatalf("[boot] 打开 SQLite 数据库 %q 失败: %v", cfg.DBPath, err)
	}
	defer func() {
		if err := sqlDB.Close(); err != nil {
			log.Printf("[shutdown] 关闭 SQLite 失败: %v", err)
		} else {
			log.Printf("[shutdown] SQLite 已安全关闭")
		}
	}()

	if err := db.Migrate(ctx, sqlDB); err != nil {
		log.Fatalf("[boot] 执行数据库迁移失败: %v", err)
	}

	// 2. 加载共享静态目录（mechas / skills / gacha_pools / progression / quiz_bank）并同步卡池
	catStore, err := catalog.Load(cfg.DataDir)
	if err != nil {
		log.Fatalf("[boot] 加载共享配置目录 %q 失败: %v", cfg.DataDir, err)
	}
	if err := catStore.SyncPoolsToDB(ctx, sqlDB); err != nil {
		log.Fatalf("[boot] 同步卡池配置到数据库失败: %v", err)
	}

	snap := catStore.Snapshot()
	season, err := db.EnsureActiveSeason(ctx, sqlDB, startedAt, snap.Progression.Season.DurationDays)
	if err != nil {
		log.Fatalf("[boot] 初始化 30 天月度赛季失败: %v", err)
	}

	// 3. 装配全部业务领域服务与处理器
	authSvc := auth.NewService(sqlDB, catStore, cfg.SessionTTL, cfg.BcryptCost)
	authHandler := auth.NewHandler(authSvc, cfg.CookieName, cfg.CookieSecure, cfg.SessionTTL)

	quizSvc := quiz.NewService(sqlDB, catStore)
	quizHandler := quiz.NewHandler(quizSvc)
	quizHandler.RoomHub().StartCleanup(ctx)

	gachaSvc := gacha.NewService(sqlDB, catStore)
	go gachaSvc.RunFirstWeek(ctx)
	gachaHandler := gacha.NewHandler(gachaSvc)

	progSvc := progression.NewService(sqlDB, catStore)
	progHandler := progression.NewHandler(progSvc)

	rosterSvc := roster.NewService(sqlDB, catStore)
	if err := roster.EnsureSchema(ctx, sqlDB); err != nil {
		log.Fatalf("[boot] 校验 roster 数据库结构失败: %v", err)
	}
	rosterHandler := roster.NewHandler(rosterSvc)

	matchSvc := match.NewService(sqlDB, catStore)
	if err := match.EnsureSchema(ctx, sqlDB); err != nil {
		log.Fatalf("[boot] 校验 match 数据库结构失败: %v", err)
	}
	matchHandler := match.NewHandler(matchSvc)

	lbSvc := leaderboard.NewService(sqlDB, catStore)
	lbHandler := leaderboard.NewHandler(lbSvc, leaderboard.NewOptionalAuthExtractor(authSvc, authHandler))

	lobbyHandler := httpapi.NewLobbyHandler(sqlDB, catStore, rosterSvc, lbSvc, quizSvc)

	roomSvc := room.NewService(sqlDB, catStore)
	roomSvc.StartCleanup(ctx)
	roomHandler := room.NewHandler(roomSvc)

	// 4. 装配全站路由器（含 Recover / CORS+CSRF / RateLimit / SPA dist/ 托管）
	router := httpapi.NewRouter(httpapi.RouterDeps{
		Catalog:     catStore,
		Auth:        authHandler,
		Roster:      rosterHandler,
		Progression: progHandler,
		Match:       matchHandler,
		Leaderboard: lbHandler,
		ExtraProtectedRegistrars: []httpapi.ProtectedRouteRegistrar{
			quizHandler,
			gachaHandler,
			lobbyHandler,
			roomHandler,
		},
		WebDir:     cfg.WebDir,
		CookieName: cfg.CookieName,
		StartedAt:  startedAt,
	})

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	// 打印启动摘要（监听端口 / 数据库路径 / catalogHash / 题库年级与题目数 / 当前 30 天赛季 ID）
	gradeSummary := formatQuizSummary(snap)
	log.Printf("================================================================")
	log.Printf("[owland-server] AEGIS ZERO // 机甲决斗 v6.0 服务端启动成功")
	log.Printf("  监听地址     : %s", cfg.Addr)
	log.Printf("  数据库路径   : %s", cfg.DBPath)
	log.Printf("  静态目录     : %s (SPA=%s)", cfg.DataDir, cfg.WebDir)
	log.Printf("  CatalogHash  : %s", snap.CatalogHash)
	log.Printf("  机甲与技能   : %d 台机甲 / %d 条技能 / %d 个卡池",
		len(snap.Mechas.Order), len(snap.Skills.Skills), len(snap.GachaPools.Pools))
	log.Printf("  题库统计     : %s", gradeSummary)
	log.Printf("  当前月度赛季 : %s (%s, %d天)", season.ID, season.Name, season.DurationDays)
	log.Printf("================================================================")

	errCh := make(chan error, 1)
	go func() {
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		if err != nil {
			log.Fatalf("[owland-server] HTTP 服务异常退出: %v", err)
		}
	case <-ctx.Done():
		log.Printf("[shutdown] 收到退出信号，正在关闭 SSE 房间流并优雅停止 HTTP 服务...")
		if closed := roomSvc.CloseAll("server_shutdown"); closed > 0 {
			log.Printf("[shutdown] 已通知关闭 %d 个活跃房间", closed)
		}
		if closed := quizHandler.RoomHub().CloseAll("server_shutdown"); closed > 0 {
			log.Printf("[shutdown] 已通知关闭 %d 个单词侏罗纪联机房间", closed)
		}
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("[shutdown] HTTP 优雅关闭超时/失败: %v", err)
		} else {
			log.Printf("[shutdown] HTTP 服务已优雅关闭")
		}
	}
}

func formatQuizSummary(snap *catalog.Snapshot) string {
	counts := make(map[string]int, len(snap.QuizBank.Grades))
	totalEnabled := 0
	for _, q := range snap.QuizBank.Questions {
		if q.Enabled {
			counts[q.Grade]++
			totalEnabled++
		}
	}
	parts := make([]string, 0, len(snap.QuizBank.Grades))
	for _, g := range snap.QuizBank.Grades {
		state := "启用"
		if !g.Enabled {
			state = "停用"
		}
		parts = append(parts, fmt.Sprintf("%s(%s/%s):%d题", g.ID, g.Label, state, counts[g.ID]))
	}
	return fmt.Sprintf("共 %d 年级 / %d 启用题 [%s]", len(snap.QuizBank.Grades), totalEnabled, strings.Join(parts, ", "))
}
