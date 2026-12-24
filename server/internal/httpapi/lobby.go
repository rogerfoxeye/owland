package httpapi

import (
	"database/sql"
	"net/http"
	"time"

	"owland/server/internal/auth"
	"owland/server/internal/catalog"
	"owland/server/internal/gacha"
	"owland/server/internal/leaderboard"
	"owland/server/internal/quiz"
	"owland/server/internal/roster"
)

// LobbySeasonStats 汇总当前登录玩家在本赛季的战绩与胜场榜排名。
type LobbySeasonStats struct {
	SeasonID         string  `json:"seasonId"`
	Wins             int     `json:"wins"`
	Losses           int     `json:"losses"`
	MatchesPlayed    int     `json:"matchesPlayed"`
	WinRate          float64 `json:"winRate"`
	CurrentWinStreak int     `json:"currentWinStreak"`
	BestWinStreak    int     `json:"bestWinStreak"`
	Rating           int     `json:"rating"`
	PeakRating       int     `json:"peakRating"`
	TotalParries     int     `json:"totalParries"`
	TotalDamageDealt int     `json:"totalDamageDealt"`
	WinsRank         *int    `json:"winsRank"`
}

// LobbyResponse 是 GET /api/lobby 的首屏全量聚合响应，1 次请求拉满大厅所有核心状态。
type LobbyResponse struct {
	FirstWeek          gacha.FirstWeek         `json:"firstWeek"`
	User               auth.User               `json:"user"`
	EffectiveGrade     string                  `json:"effectiveGrade"`
	RegisteredGrade    string                  `json:"registeredGrade"`
	EffectiveTerm      string                  `json:"effectiveTerm"`
	RegisteredTerm     string                  `json:"registeredTerm"`
	UnitProgress       map[string]int          `json:"unitProgress"`
	GradeAnchorYear    int                     `json:"gradeAnchorYear"`
	AutoPromoteGrade   bool                    `json:"autoPromoteGrade"`
	PromotedCount      int                     `json:"promotedCount"`
	NextPromoteAt      string                  `json:"nextPromoteAt"`
	Wallet             roster.WalletView       `json:"wallet"`
	ActiveMecha        *roster.MechaBagItem    `json:"activeMecha"`
	OwnedCount         int                     `json:"ownedCount"`
	TotalMechaCount    int                     `json:"totalMechaCount"`
	CurrentSeason      *leaderboard.SeasonView `json:"currentSeason"`
	MySeasonStats      LobbySeasonStats        `json:"mySeasonStats"`
	ActivePoolCount    int                     `json:"activePoolCount"`
	UnopenedChestCount int                     `json:"unopenedChestCount"`
	QuizState          *quiz.SessionState      `json:"quizState"`
	Grades             []catalog.GradeDef      `json:"grades"`
	Subjects           []catalog.SubjectDef    `json:"subjects"`
	CatalogHash        string                  `json:"catalogHash"`
}

// LobbyHandler 实现 ProtectedRouteRegistrar，挂载 GET /api/lobby 聚合端点。
type LobbyHandler struct {
	sqlDB       *sql.DB
	catalog     *catalog.Store
	roster      *roster.Service
	leaderboard *leaderboard.Service
	quiz        *quiz.Service
	Now         func() time.Time
}

func NewLobbyHandler(
	sqlDB *sql.DB,
	cat *catalog.Store,
	rosterSvc *roster.Service,
	lbSvc *leaderboard.Service,
	quizSvc *quiz.Service,
) *LobbyHandler {
	return &LobbyHandler{
		sqlDB:       sqlDB,
		catalog:     cat,
		roster:      rosterSvc,
		leaderboard: lbSvc,
		quiz:        quizSvc,
		Now:         time.Now,
	}
}

// RegisterRoutes 注册受登录保护的大厅聚合端点 GET /api/lobby。
func (h *LobbyHandler) RegisterRoutes(mux *http.ServeMux, requireAuth func(http.Handler) http.Handler) {
	mux.Handle("GET /api/lobby", requireAuth(http.HandlerFunc(h.handleLobby)))
}

func (h *LobbyHandler) handleLobby(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		WriteError(w, http.StatusUnauthorized, "unauthorized", "请先登录账号")
		return
	}

	ctx := r.Context()
	snap := h.catalog.Snapshot()
	nowMs := h.Now().UnixMilli()
	first, err := gacha.ResolveFirstWeek(ctx, h.sqlDB, snap.GachaPools, user.ID, nowMs)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "internal_error", "新手保障结算失败")
		return
	}

	// 1. 解析当前有效年级与学期（含学年自动升年级逻辑）
	gradeInfo := catalog.ResolveEffectiveGrade(catalog.GradeAnchorInput{
		RegisteredGrade:  user.RegisteredGrade,
		RegisteredTerm:   user.RegisteredTerm,
		GradeAnchorYear:  user.GradeAnchorYear,
		AutoPromoteGrade: user.AutoPromoteGrade,
	}, nowMs, snap.QuizBank)
	unitProg := user.UnitProgress
	if unitProg == nil {
		unitProg = map[string]int{}
	}

	// 2. 拉取玩家钱包、全部机甲与当前出战机甲（含 100% 全属性面板）
	bag, err := h.roster.GetBag(ctx, user.ID)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "internal_error", "获取大厅机库数据失败")
		return
	}

	var activeMecha *roster.MechaBagItem
	ownedCount := 0
	for i := range bag.Mechas {
		item := bag.Mechas[i]
		if item.Owned {
			ownedCount++
		}
		if item.MechaID == bag.ActiveMechaID || (activeMecha == nil && item.IsActive) {
			cp := item
			activeMecha = &cp
		}
	}
	if activeMecha == nil {
		for i := range bag.Mechas {
			if bag.Mechas[i].Owned {
				cp := bag.Mechas[i]
				activeMecha = &cp
				break
			}
		}
	}

	// 3. 拉取当前 30 天月度赛季与个人本赛季战绩/胜场榜名次
	season, err := h.leaderboard.CurrentSeason(ctx)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "internal_error", "获取当前赛季信息失败")
		return
	}

	myStats := LobbySeasonStats{
		SeasonID:   season.ID,
		Rating:     snap.Progression.Season.InitialRating,
		PeakRating: snap.Progression.Season.InitialRating,
	}
	if myStats.Rating <= 0 {
		myStats.Rating = 1000
		myStats.PeakRating = 1000
	}

	lbResp, err := h.leaderboard.QueryLeaderboard(ctx, leaderboard.LeaderboardQuery{
		Type:     "wins",
		SeasonID: season.ID,
		Limit:    1,
		Offset:   0,
		ViewerID: user.ID,
	})
	if err == nil && lbResp != nil {
		myStats.WinsRank = lbResp.MyRank
		if lbResp.MyEntry != nil {
			myStats.Wins = lbResp.MyEntry.Wins
			myStats.Losses = lbResp.MyEntry.Losses
			myStats.MatchesPlayed = lbResp.MyEntry.MatchesPlayed
			myStats.WinRate = lbResp.MyEntry.WinRate
			myStats.CurrentWinStreak = lbResp.MyEntry.CurrentWinStreak
			myStats.BestWinStreak = lbResp.MyEntry.BestWinStreak
			myStats.Rating = lbResp.MyEntry.Rating
			myStats.PeakRating = lbResp.MyEntry.PeakRating
			myStats.TotalParries = lbResp.MyEntry.TotalParries
			myStats.TotalDamageDealt = lbResp.MyEntry.TotalDamageDealt
		}
	}

	// 4. 统计开放卡池数与答题状态/未开宝箱数
	activePoolCount := len(snap.GachaPools.WeeklyPools(time.UnixMilli(nowMs)).Pools)

	quizState, err := h.quiz.GetState(ctx, user)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "internal_error", "获取答题充能状态失败")
		return
	}

	WriteJSON(w, http.StatusOK, LobbyResponse{
		FirstWeek:          first,
		User:               *user,
		EffectiveGrade:     gradeInfo.EffectiveGrade,
		RegisteredGrade:    gradeInfo.RegisteredGrade,
		EffectiveTerm:      gradeInfo.EffectiveTerm,
		RegisteredTerm:     gradeInfo.RegisteredTerm,
		UnitProgress:       unitProg,
		GradeAnchorYear:    gradeInfo.GradeAnchorYear,
		AutoPromoteGrade:   gradeInfo.AutoPromoteGrade,
		PromotedCount:      gradeInfo.PromotedCount,
		NextPromoteAt:      gradeInfo.NextPromoteAt,
		Wallet:             bag.Wallet,
		ActiveMecha:        activeMecha,
		OwnedCount:         ownedCount,
		TotalMechaCount:    len(snap.Mechas.Order),
		CurrentSeason:      season,
		MySeasonStats:      myStats,
		ActivePoolCount:    activePoolCount,
		UnopenedChestCount: quizState.UnopenedChests,
		QuizState:          quizState,
		Grades:             snap.QuizBank.Grades,
		Subjects:           snap.QuizBank.Subjects,
		CatalogHash:        snap.CatalogHash,
	})
}
