package room

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"math/big"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"owland/server/internal/catalog"
	"owland/server/internal/progression"
)

const (
	StatusWaiting  = "waiting"
	StatusFighting = "fighting"
	StatusFinished = "finished"
	StatusClosed   = "closed"

	MaxActiveRooms       = 50
	RoomIdleTTL          = 30 * time.Minute
	CleanupInterval      = 60 * time.Second
	CheerCapPerSide       = 6
	CheerCooldownMs       = int64(3000)
	CheerEnergyGain       = 8
	CheerHealPct          = 0.015
	MaxRewardedRoomDuels  = 5
	SubscriberBufferSize  = 32
	SSEKeepaliveInterval = 15 * time.Second
	MinFinishElapsedMs   = int64(10_000)
	MinFinishDurationSec = 10.0
	MaxFinishDurationSec = 600.0
)

var (
	ErrInvalidInput    = errors.New("房间参数不合法")
	ErrRoomNotFound    = errors.New("房间不存在或已关闭")
	ErrRoomFull        = errors.New("房间已满员")
	ErrRoomLimit       = errors.New("当前活跃房间数已达上限，请稍后再试")
	ErrInvalidMecha    = errors.New("所选机甲配置不存在")
	ErrMechaNotOwned   = errors.New("尚未拥有所选出战机甲")
	ErrNotHost         = errors.New("仅房主可执行此操作")
	ErrNotGuest        = errors.New("仅挑战者可执行此操作")
	ErrNotParticipant  = errors.New("仅房内对阵双方可执行此操作")
	ErrGuestRequired   = errors.New("等待挑战者加入后再开战")
	ErrInvalidState    = errors.New("当前房间状态不允许该操作")
	ErrNotFighting     = errors.New("当前未处于对战中")
	ErrTooFastFinish   = errors.New("对局时间过短，暂无法结算")
	ErrCheerCapped            = errors.New("该方本局应援次数已达上限")
	ErrInsufficientBattleFuel = errors.New("出击燃料不足，先去做题充能吧！")
	ErrCodeExhausted          = errors.New("暂时无法分配房间号，请稍后重试")
	roomCodeRegexp            = regexp.MustCompile(`^[0-9]{4}$`)
	roomCodeRangeUpper        = big.NewInt(9000)
)

// InsufficientFuelError 表示房主或挑战者出击燃料不足，阻止零成本刷 PvP。
type InsufficientFuelError struct {
	Role               string
	DisplayName        string
	QuestionsPerBattle int
}

func (e *InsufficientFuelError) Error() string {
	who := strings.TrimSpace(e.DisplayName)
	if who != "" {
		return fmt.Sprintf("%s【%s】出击燃料不足，先去做题充能吧！（满 %d 充能点补充 1 格）", e.Role, who, e.QuestionsPerBattle)
	}
	return fmt.Sprintf("%s出击燃料不足，先去做题充能吧！（满 %d 充能点补充 1 格）", e.Role, e.QuestionsPerBattle)
}

func (e *InsufficientFuelError) Unwrap() error {
	return ErrInsufficientBattleFuel
}

// CheerCooldownError 表示该用户触发了应援冷却限制。
type CheerCooldownError struct {
	RetryAfterMs int64
}

func (e *CheerCooldownError) Error() string {
	return fmt.Sprintf("应援冷却中，请 %d 毫秒后再试", e.RetryAfterMs)
}

type RoomSlot struct {
	UserID      int64                       `json:"userId"`
	DisplayName string                      `json:"displayName"`
	MechaID     string                      `json:"mechaId"`
	Level       int                         `json:"level"`
	Star        int                         `json:"star"`
	Modifiers   progression.CombatModifiers `json:"modifiers"`
	Ready       bool                        `json:"ready"`
}

type RoomFinishResult struct {
	WinnerSlot   string  `json:"winnerSlot"` // "p1" | "p2"
	Reason       string  `json:"reason"`     // "ko" | "timeout"
	DurationSec  float64 `json:"durationSec"`
	CheerP1      int     `json:"cheerP1"`
	CheerP2      int     `json:"cheerP2"`
	FinishedAtMs int64   `json:"finishedAtMs"`
}

type RoomView struct {
	Code         string            `json:"code"`
	Status       string            `json:"status"` // "waiting" | "fighting" | "finished" | "closed"
	FairMode     bool              `json:"fairMode"`
	Host         RoomSlot          `json:"host"`
	Guest        *RoomSlot         `json:"guest"`
	GuestLeft    bool              `json:"guestLeft,omitempty"`
	Seed         uint32            `json:"seed"`
	CheerP1      int               `json:"cheerP1"`
	CheerP2      int               `json:"cheerP2"`
	CheerSeq     int               `json:"cheerSeq"`
	CheerCap     int               `json:"cheerCap"`  // 6
	CheerCdMs    int64             `json:"cheerCdMs"` // 3000
	StartedAtMs  int64             `json:"startedAtMs"`
	UpdatedAtMs  int64             `json:"updatedAtMs"`
	FinishResult *RoomFinishResult `json:"finishResult"`
	ViewerCount  int               `json:"viewerCount"`
}

type RoomSummary struct {
	Code         string `json:"code"`
	Status       string `json:"status"`
	FairMode     bool   `json:"fairMode"`
	HostName     string `json:"hostName"`
	HostMechaID  string `json:"hostMechaId"`
	HostLevel    int    `json:"hostLevel"`
	HostStar     int    `json:"hostStar"`
	GuestName    string `json:"guestName,omitempty"`
	GuestMechaID string `json:"guestMechaId,omitempty"`
	CheerP1      int    `json:"cheerP1"`
	CheerP2      int    `json:"cheerP2"`
	ViewerCount  int    `json:"viewerCount"`
	UpdatedAtMs  int64  `json:"updatedAtMs"`
}

type RoomCheerEvent struct {
	Code         string  `json:"code"`
	Side         string  `json:"side"`
	SenderUserID int64   `json:"senderUserId"`
	SenderName   string  `json:"senderName"`
	CheerSeq     int     `json:"cheerSeq"`
	CheerP1      int     `json:"cheerP1"`
	CheerP2      int     `json:"cheerP2"`
	EnergyGain   int     `json:"energyGain"` // 8
	HealPct      float64 `json:"healPct"`    // 0.015
	TsMs         int64   `json:"tsMs"`
}

type FinishRequest struct {
	WinnerSlot  string  `json:"winnerSlot"`
	Reason      string  `json:"reason"`
	DurationSec float64 `json:"durationSec"`
}

type sseEvent struct {
	Event string
	Data  []byte
}

type subscriber struct {
	ch chan sseEvent
}

func (sub *subscriber) send(evt sseEvent) {
	select {
	case sub.ch <- evt:
	default:
		// 丢弃最旧事件以优先推送最新状态，避免慢连接阻塞广播
		select {
		case <-sub.ch:
		default:
		}
		select {
		case sub.ch <- evt:
		default:
		}
	}
}

type roomRecord struct {
	code              string
	status            string
	fairMode          bool
	fairBaseMods      progression.CombatModifiers
	host              RoomSlot
	guest             *RoomSlot
	guestLeft         bool
	duelID            string
	seed              uint32
	cheerP1           int
	cheerP2           int
	cheerSeq          int
	lastCheerAtByUser map[int64]int64
	startedAtMs       int64
	updatedAtMs       int64
	finishResult      *RoomFinishResult
	starting          bool
	finishing         bool
	subscribers       map[*subscriber]struct{}
}

func cloneSlot(src RoomSlot) RoomSlot {
	cp := src
	if src.Modifiers.EquippedChips != nil {
		chips := make([]string, len(src.Modifiers.EquippedChips))
		copy(chips, src.Modifiers.EquippedChips)
		cp.Modifiers.EquippedChips = chips
	}
	return cp
}

func equalizeSlot(slot *RoomSlot, baseMods progression.CombatModifiers) {
	slot.Level = 1
	slot.Star = 0
	cp := baseMods
	if baseMods.EquippedChips != nil {
		chips := make([]string, len(baseMods.EquippedChips))
		copy(chips, baseMods.EquippedChips)
		cp.EquippedChips = chips
	} else {
		cp.EquippedChips = []string{}
	}
	slot.Modifiers = cp
}

func (rec *roomRecord) snapshotLocked() RoomView {
	host := cloneSlot(rec.host)
	var guest *RoomSlot
	if rec.guest != nil {
		cp := cloneSlot(*rec.guest)
		guest = &cp
	}
	if rec.fairMode && (rec.status == StatusFighting || rec.status == StatusFinished) {
		// 公平模式：对局中与完赛后的所有快照（含 SSE 重连、应援、更新与结算）统一拉平为 Lv1 0★ 基础面板，防止泄露真实养成属性
		equalizeSlot(&host, rec.fairBaseMods)
		if guest != nil {
			equalizeSlot(guest, rec.fairBaseMods)
		}
	}
	var finish *RoomFinishResult
	if rec.finishResult != nil {
		cp := *rec.finishResult
		finish = &cp
	}
	return RoomView{
		Code:         rec.code,
		Status:       rec.status,
		FairMode:     rec.fairMode,
		Host:         host,
		Guest:        guest,
		GuestLeft:    rec.guestLeft,
		Seed:         rec.seed,
		CheerP1:      rec.cheerP1,
		CheerP2:      rec.cheerP2,
		CheerSeq:     rec.cheerSeq,
		CheerCap:     CheerCapPerSide,
		CheerCdMs:    CheerCooldownMs,
		StartedAtMs:  rec.startedAtMs,
		UpdatedAtMs:  rec.updatedAtMs,
		FinishResult: finish,
		ViewerCount:  len(rec.subscribers),
	}
}

func (rec *roomRecord) summaryLocked() RoomSummary {
	hostLevel := rec.host.Level
	hostStar := rec.host.Star
	if rec.fairMode && (rec.status == StatusFighting || rec.status == StatusFinished) {
		hostLevel = 1
		hostStar = 0
	}
	sum := RoomSummary{
		Code:        rec.code,
		Status:      rec.status,
		FairMode:    rec.fairMode,
		HostName:    rec.host.DisplayName,
		HostMechaID: rec.host.MechaID,
		HostLevel:   hostLevel,
		HostStar:    hostStar,
		CheerP1:     rec.cheerP1,
		CheerP2:     rec.cheerP2,
		ViewerCount: len(rec.subscribers),
		UpdatedAtMs: rec.updatedAtMs,
	}
	if rec.guest != nil {
		sum.GuestName = rec.guest.DisplayName
		sum.GuestMechaID = rec.guest.MechaID
	}
	return sum
}

func (rec *roomRecord) broadcastLocked(eventName string, payload any) {
	if len(rec.subscribers) == 0 {
		return
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	evt := sseEvent{Event: eventName, Data: raw}
	for sub := range rec.subscribers {
		sub.send(evt)
	}
}

// Service 管理局域网约战房间对决的内存状态、SSE 订阅广播与机甲属性快照校验。
type Service struct {
	sqlDB   *sql.DB
	catalog *catalog.Store

	Now               func() time.Time
	IdleTTL           time.Duration
	CleanupInterval   time.Duration
	KeepaliveInterval time.Duration
	MaxRooms          int

	mu    sync.Mutex
	rooms map[string]*roomRecord
}

func NewService(sqlDB *sql.DB, cat *catalog.Store) *Service {
	return &Service{
		sqlDB:             sqlDB,
		catalog:           cat,
		Now:               time.Now,
		IdleTTL:           RoomIdleTTL,
		CleanupInterval:   CleanupInterval,
		KeepaliveInterval: SSEKeepaliveInterval,
		MaxRooms:          MaxActiveRooms,
		rooms:             make(map[string]*roomRecord),
	}
}

func IsValidRoomCode(code string) bool {
	return roomCodeRegexp.MatchString(code)
}

// StartCleanup 启动后台定时清理协程，随 ctx 取消优雅退出。
func (s *Service) StartCleanup(ctx context.Context) {
	interval := s.CleanupInterval
	if interval <= 0 {
		interval = CleanupInterval
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.CleanupExpired()
			}
		}
	}()
}

// CloseAll 关闭全部活跃房间并通知 SSE 订阅流立即退出（用于服务端优雅停机）。
func (s *Service) CloseAll(reason string) int {
	s.mu.Lock()
	defer s.mu.Unlock()

	codes := make([]string, 0, len(s.rooms))
	for code := range s.rooms {
		codes = append(codes, code)
	}
	for _, code := range codes {
		s.closeRoomLocked(code, reason)
	}
	return len(codes)
}

func (s *Service) fairBaseModifiers() progression.CombatModifiers {
	return progression.ComputeCombatModifiers(s.catalog.Snapshot().Progression, 1, 0, nil)
}

func (s *Service) cleanupExpiredLocked(nowMs int64) int {
	ttl := s.IdleTTL
	if ttl <= 0 {
		ttl = RoomIdleTTL
	}
	ttlMs := ttl.Milliseconds()
	closed := 0
	for code, rec := range s.rooms {
		if rec.starting || rec.finishing {
			continue
		}
		if nowMs-rec.updatedAtMs >= ttlMs {
			s.closeRoomLocked(code, "idle_expired")
			closed++
		}
	}
	return closed
}

// CleanupExpired 清理超过 IdleTTL 未活跃的房间并优雅关闭所有订阅流。
func (s *Service) CleanupExpired() int {
	nowMs := s.Now().UnixMilli()
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cleanupExpiredLocked(nowMs)
}

// List 返回全部活跃非关闭房间摘要（按更新时间倒序）。
func (s *Service) List() []RoomSummary {
	s.mu.Lock()
	defer s.mu.Unlock()

	out := make([]RoomSummary, 0, len(s.rooms))
	for _, rec := range s.rooms {
		if rec.status == StatusClosed {
			continue
		}
		out = append(out, rec.summaryLocked())
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].UpdatedAtMs != out[j].UpdatedAtMs {
			return out[i].UpdatedAtMs > out[j].UpdatedAtMs
		}
		return out[i].Code > out[j].Code
	})
	return out
}

// Create 创建新的 4 位数字房间号约战房间，自动关闭该房主先前 waiting/finished 的旧房间。
func (s *Service) Create(ctx context.Context, userID int64, displayName, mechaID string) (*RoomView, error) {
	slot, err := s.loadOwnedSlot(ctx, userID, displayName, mechaID, true)
	if err != nil {
		return nil, err
	}

	nowMs := s.Now().UnixMilli()
	maxRooms := s.MaxRooms
	if maxRooms <= 0 {
		maxRooms = MaxActiveRooms
	}
	baseMods := s.fairBaseModifiers()

	s.mu.Lock()
	defer s.mu.Unlock()

	// 先关闭同一房主之前处于 waiting / finished 的旧房间，跳过正在开战或结算事务中的房间
	for code, rec := range s.rooms {
		if rec.host.UserID == userID && !rec.starting && !rec.finishing && (rec.status == StatusWaiting || rec.status == StatusFinished) {
			s.closeRoomLocked(code, "host_new_room")
		}
	}

	s.cleanupExpiredLocked(nowMs)
	if len(s.rooms) >= maxRooms {
		return nil, ErrRoomLimit
	}

	code, err := s.generateUniqueCodeLocked()
	if err != nil {
		return nil, err
	}

	rec := &roomRecord{
		code:              code,
		status:            StatusWaiting,
		fairMode:          true,
		fairBaseMods:      baseMods,
		host:              slot,
		lastCheerAtByUser: make(map[int64]int64),
		updatedAtMs:       nowMs,
		subscribers:       make(map[*subscriber]struct{}),
	}
	s.rooms[code] = rec
	view := rec.snapshotLocked()
	return &view, nil
}

// Join 加入房间成为挑战者 P2；若调用者已是房主或当前 P2 则幂等返回当前房间状态。
func (s *Service) Join(ctx context.Context, code string, userID int64, displayName, mechaID string) (*RoomView, error) {
	if !IsValidRoomCode(code) {
		return nil, ErrRoomNotFound
	}

	s.mu.Lock()
	rec, ok := s.rooms[code]
	if !ok || rec.status == StatusClosed {
		s.mu.Unlock()
		return nil, ErrRoomNotFound
	}
	if rec.host.UserID == userID {
		view := rec.snapshotLocked()
		s.mu.Unlock()
		return &view, nil
	}
	if rec.guest != nil && rec.guest.UserID == userID {
		if rec.guestLeft {
			if rec.starting || rec.finishing {
				s.mu.Unlock()
				return nil, ErrInvalidState
			}
			rec.guestLeft = false
			rec.updatedAtMs = s.Now().UnixMilli()
			view := rec.snapshotLocked()
			rec.broadcastLocked("room_update", view)
			s.mu.Unlock()
			return &view, nil
		}
		view := rec.snapshotLocked()
		s.mu.Unlock()
		return &view, nil
	}
	if rec.guest != nil {
		s.mu.Unlock()
		return nil, ErrRoomFull
	}
	if rec.starting || rec.finishing || rec.status == StatusFighting {
		s.mu.Unlock()
		return nil, ErrInvalidState
	}
	s.mu.Unlock()

	slot, err := s.loadOwnedSlot(ctx, userID, displayName, mechaID, true)
	if err != nil {
		return nil, err
	}

	nowMs := s.Now().UnixMilli()
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, ok = s.rooms[code]
	if !ok || rec.status == StatusClosed {
		return nil, ErrRoomNotFound
	}
	if rec.host.UserID == userID {
		view := rec.snapshotLocked()
		return &view, nil
	}
	if rec.guest != nil && rec.guest.UserID == userID {
		if rec.guestLeft {
			if rec.starting || rec.finishing {
				return nil, ErrInvalidState
			}
			rec.guestLeft = false
			rec.updatedAtMs = nowMs
			view := rec.snapshotLocked()
			rec.broadcastLocked("room_update", view)
			return &view, nil
		}
		view := rec.snapshotLocked()
		return &view, nil
	}
	if rec.guest != nil {
		return nil, ErrRoomFull
	}
	if rec.starting || rec.finishing || rec.status == StatusFighting {
		return nil, ErrInvalidState
	}

	rec.guest = &slot
	rec.guestLeft = false
	rec.updatedAtMs = nowMs
	view := rec.snapshotLocked()
	rec.broadcastLocked("room_update", view)
	return &view, nil
}

// SwitchMecha 允许房主或挑战者在 waiting/finished 阶段切换已拥有的出战机甲。
func (s *Service) SwitchMecha(ctx context.Context, code string, userID int64, displayName, mechaID string) (*RoomView, error) {
	if !IsValidRoomCode(code) {
		return nil, ErrRoomNotFound
	}
	if strings.TrimSpace(mechaID) == "" {
		return nil, fmt.Errorf("%w: 缺少 mechaId", ErrInvalidInput)
	}

	s.mu.Lock()
	rec, ok := s.rooms[code]
	if !ok || rec.status == StatusClosed {
		s.mu.Unlock()
		return nil, ErrRoomNotFound
	}
	isHost := rec.host.UserID == userID
	isGuest := rec.guest != nil && rec.guest.UserID == userID
	if !isHost && !isGuest {
		s.mu.Unlock()
		return nil, ErrNotParticipant
	}
	if rec.starting || rec.finishing || (rec.status != StatusWaiting && rec.status != StatusFinished) {
		s.mu.Unlock()
		return nil, ErrInvalidState
	}
	s.mu.Unlock()

	slot, err := s.loadOwnedSlot(ctx, userID, displayName, mechaID, false)
	if err != nil {
		return nil, err
	}

	nowMs := s.Now().UnixMilli()
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, ok = s.rooms[code]
	if !ok || rec.status == StatusClosed {
		return nil, ErrRoomNotFound
	}
	if rec.starting || rec.finishing || (rec.status != StatusWaiting && rec.status != StatusFinished) {
		return nil, ErrInvalidState
	}
	if rec.host.UserID == userID {
		slot.Ready = false
		rec.host = slot
	} else if rec.guest != nil && rec.guest.UserID == userID {
		slot.Ready = false
		rec.guest = &slot
	} else {
		return nil, ErrNotParticipant
	}

	rec.updatedAtMs = nowMs
	view := rec.snapshotLocked()
	rec.broadcastLocked("room_update", view)
	return &view, nil
}

// SetReady 切换挑战者准备状态（仅限 waiting/finished）。
func (s *Service) SetReady(code string, userID int64, ready bool) (*RoomView, error) {
	if !IsValidRoomCode(code) {
		return nil, ErrRoomNotFound
	}

	nowMs := s.Now().UnixMilli()
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, ok := s.rooms[code]
	if !ok || rec.status == StatusClosed {
		return nil, ErrRoomNotFound
	}
	if rec.guest == nil || rec.guest.UserID != userID {
		return nil, ErrNotGuest
	}
	if rec.starting || rec.finishing || (rec.status != StatusWaiting && rec.status != StatusFinished) {
		return nil, ErrInvalidState
	}

	rec.guest.Ready = ready
	rec.updatedAtMs = nowMs
	view := rec.snapshotLocked()
	rec.broadcastLocked("room_update", view)
	return &view, nil
}

// SetFairMode 由房主在等待/完赛阶段切换「公平竞技」（默认开启：双方拉平为 Lv1 0★ 基础属性）。
func (s *Service) SetFairMode(code string, userID int64, fairMode bool) (*RoomView, error) {
	if !IsValidRoomCode(code) {
		return nil, ErrRoomNotFound
	}
	nowMs := s.Now().UnixMilli()
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, ok := s.rooms[code]
	if !ok || rec.status == StatusClosed {
		return nil, ErrRoomNotFound
	}
	if rec.host.UserID != userID {
		return nil, ErrNotHost
	}
	if rec.starting || rec.finishing || (rec.status != StatusWaiting && rec.status != StatusFinished) {
		return nil, ErrInvalidState
	}
	rec.fairMode = fairMode
	rec.updatedAtMs = nowMs
	view := rec.snapshotLocked()
	rec.broadcastLocked("room_update", view)
	return &view, nil
}

// Start 由房主发起约战，原子扣除双方各 1 格出击燃料（任一方不足则整笔回滚，杜绝零答题无限刷 PvP）。
func (s *Service) Start(ctx context.Context, code string, userID int64) (*RoomView, error) {
	if !IsValidRoomCode(code) {
		return nil, ErrRoomNotFound
	}

	seed, err := generateRoomSeed()
	if err != nil {
		return nil, err
	}
	duelID, err := generateDuelID()
	if err != nil {
		return nil, err
	}
	nowMs := s.Now().UnixMilli()
	snap := s.catalog.Snapshot()
	fuelCfg := snap.Progression.Rules.NormalizedBattleFuel()
	baseMods := progression.ComputeCombatModifiers(snap.Progression, 1, 0, nil)

	s.mu.Lock()
	rec, ok := s.rooms[code]
	if !ok || rec.status == StatusClosed {
		s.mu.Unlock()
		return nil, ErrRoomNotFound
	}
	if rec.host.UserID != userID {
		s.mu.Unlock()
		return nil, ErrNotHost
	}
	if rec.guest == nil {
		s.mu.Unlock()
		return nil, ErrGuestRequired
	}
	if rec.starting || rec.finishing || (rec.status != StatusWaiting && rec.status != StatusFinished) {
		s.mu.Unlock()
		return nil, ErrInvalidState
	}
	rec.starting = true
	startingHeld := true
	defer func() {
		if !startingHeld {
			return
		}
		s.mu.Lock()
		if cur, exists := s.rooms[code]; exists && cur == rec {
			cur.starting = false
		}
		s.mu.Unlock()
	}()
	hostID, hostName := rec.host.UserID, rec.host.DisplayName
	guestID, guestName := rec.guest.UserID, rec.guest.DisplayName
	s.mu.Unlock()

	// 单事务原子扣除双方各 1 格燃料，任一方不足整体回滚，无人白扣燃料
	refID := roomDuelRefID(code, duelID, seed)
	if err := s.deductRoomFuelTx(ctx, hostID, hostName, guestID, guestName, fuelCfg.QuestionsPerBattle, refID, nowMs); err != nil {
		return nil, err
	}

	s.mu.Lock()
	cur, exists := s.rooms[code]
	if !exists || cur != rec || rec.status == StatusClosed || rec.guest == nil || rec.guest.UserID != guestID || (rec.status != StatusWaiting && rec.status != StatusFinished) {
		if exists && cur == rec {
			rec.starting = false
			startingHeld = false
		}
		s.mu.Unlock()
		// 扣费期间若房间被关闭或挑战者已离开，立即全额退回双方燃料（不吞错，记录结构化告警）
		if refundErr := s.refundRoomFuelTx(context.Background(), hostID, guestID, refID, nowMs); refundErr != nil {
			log.Printf("ERROR room refund fuel failed after start abort: code=%s duelID=%s refID=%s hostID=%d guestID=%d err=%v", code, duelID, refID, hostID, guestID, refundErr)
		}
		if !exists || cur != rec || rec.status == StatusClosed {
			return nil, ErrRoomNotFound
		}
		return nil, ErrInvalidState
	}

	rec.starting = false
	startingHeld = false
	rec.fairBaseMods = baseMods
	rec.duelID = duelID
	rec.seed = seed
	rec.cheerP1 = 0
	rec.cheerP2 = 0
	rec.cheerSeq = 0
	rec.lastCheerAtByUser = make(map[int64]int64)
	rec.finishResult = nil
	rec.guestLeft = false
	rec.status = StatusFighting
	rec.startedAtMs = nowMs
	rec.updatedAtMs = nowMs

	view := rec.snapshotLocked()
	rec.broadcastLocked("room_start", view)
	s.mu.Unlock()
	return &view, nil
}

func (s *Service) deductRoomFuelTx(
	ctx context.Context,
	hostID int64, hostName string,
	guestID int64, guestName string,
	questionsPerBattle int,
	refID string,
	nowMs int64,
) error {
	tx, err := s.sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin room fuel tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	deductOne := func(uid int64, role, name string) error {
		res, err := tx.ExecContext(ctx, `
			UPDATE wallets
			SET battle_fuel = battle_fuel - 1, updated_at = ?
			WHERE user_id = ? AND battle_fuel >= 1
		`, nowMs, uid)
		if err != nil {
			return fmt.Errorf("deduct room fuel for %s: %w", role, err)
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return fmt.Errorf("room fuel rows affected for %s: %w", role, err)
		}
		if affected != 1 {
			return &InsufficientFuelError{
				Role:               role,
				DisplayName:        name,
				QuestionsPerBattle: questionsPerBattle,
			}
		}
		var fuelAfter int
		if err := tx.QueryRowContext(ctx, `SELECT battle_fuel FROM wallets WHERE user_id = ?`, uid).Scan(&fuelAfter); err != nil {
			return fmt.Errorf("query room fuel after deduct for %s: %w", role, err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
			VALUES (?, 'battle_fuel', -1, ?, 'room_duel_fuel', ?, ?)
		`, uid, fuelAfter, refID, nowMs); err != nil {
			return fmt.Errorf("insert room fuel ledger for %s: %w", role, err)
		}
		return nil
	}

	if err := deductOne(hostID, "房主", hostName); err != nil {
		return err
	}
	if err := deductOne(guestID, "挑战者", guestName); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Service) refundRoomFuelTx(
	ctx context.Context,
	hostID, guestID int64,
	refID string,
	nowMs int64,
) error {
	return s.refundUsersFuelTx(ctx, []int64{hostID, guestID}, refID, "room_duel_refund", nowMs)
}

// refundUsersFuelTx 无上限全额退回指定玩家的 1 格出击燃料，避免竞态期间答题所得燃料被封顶吞掉，并保证 SUM(delta) == balance_after 账本不变量。
func (s *Service) refundUsersFuelTx(
	ctx context.Context,
	userIDs []int64,
	refID string,
	reason string,
	nowMs int64,
) error {
	if len(userIDs) == 0 {
		return nil
	}
	tx, err := s.sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin room fuel refund tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	for _, uid := range userIDs {
		if uid <= 0 {
			continue
		}
		var fuelBefore int
		if err := tx.QueryRowContext(ctx, `SELECT battle_fuel FROM wallets WHERE user_id = ?`, uid).Scan(&fuelBefore); err != nil {
			return fmt.Errorf("query fuel before refund for user %d: %w", uid, err)
		}
		res, err := tx.ExecContext(ctx, `
			UPDATE wallets
			SET battle_fuel = battle_fuel + 1, updated_at = ?
			WHERE user_id = ?
		`, nowMs, uid)
		if err != nil {
			return fmt.Errorf("refund room fuel for user %d: %w", uid, err)
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return fmt.Errorf("refund room fuel rows affected for user %d: %w", uid, err)
		}
		if affected != 1 {
			return fmt.Errorf("refund room fuel wallet missing for user %d", uid)
		}
		var fuelAfter int
		if err := tx.QueryRowContext(ctx, `SELECT battle_fuel FROM wallets WHERE user_id = ?`, uid).Scan(&fuelAfter); err != nil {
			return fmt.Errorf("query fuel after refund for user %d: %w", uid, err)
		}
		delta := fuelAfter - fuelBefore
		if delta > 0 {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
				VALUES (?, 'battle_fuel', ?, ?, ?, ?, ?)
			`, uid, delta, fuelAfter, reason, refID, nowMs); err != nil {
				return fmt.Errorf("insert room fuel refund ledger for user %d: %w", uid, err)
			}
		}
	}
	return tx.Commit()
}

// Cheer 在对战期间为己方发送应援：仅限参赛双方各为己方加油（防第三账号操盘），单用户 3000ms 冷却，每方上限 6 次。
func (s *Service) Cheer(code string, userID int64, displayName, side string) (*RoomCheerEvent, *RoomView, error) {
	if !IsValidRoomCode(code) {
		return nil, nil, ErrRoomNotFound
	}
	normalizedSide := strings.ToLower(strings.TrimSpace(side))
	if normalizedSide != "p1" && normalizedSide != "p2" {
		return nil, nil, fmt.Errorf("%w: side 必须为 p1 或 p2", ErrInvalidInput)
	}

	nowMs := s.Now().UnixMilli()
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, ok := s.rooms[code]
	if !ok || rec.status == StatusClosed {
		return nil, nil, ErrRoomNotFound
	}
	if rec.finishing {
		return nil, nil, ErrInvalidState
	}
	if rec.status != StatusFighting {
		return nil, nil, ErrNotFighting
	}
	isHost := rec.host.UserID == userID
	isGuest := rec.guest != nil && rec.guest.UserID == userID && !rec.guestLeft
	if !isHost && !isGuest {
		return nil, nil, ErrNotParticipant
	}
	if (isHost && normalizedSide != "p1") || (isGuest && normalizedSide != "p2") {
		return nil, nil, fmt.Errorf("%w: 仅可为己方机甲加油", ErrInvalidInput)
	}

	if normalizedSide == "p1" && rec.cheerP1 >= CheerCapPerSide {
		return nil, nil, ErrCheerCapped
	}
	if normalizedSide == "p2" && rec.cheerP2 >= CheerCapPerSide {
		return nil, nil, ErrCheerCapped
	}

	if lastMs, exists := rec.lastCheerAtByUser[userID]; exists {
		elapsed := nowMs - lastMs
		if elapsed >= 0 && elapsed < CheerCooldownMs {
			return nil, nil, &CheerCooldownError{RetryAfterMs: CheerCooldownMs - elapsed}
		}
	}

	if normalizedSide == "p1" {
		rec.cheerP1++
	} else {
		rec.cheerP2++
	}
	rec.cheerSeq++
	rec.lastCheerAtByUser[userID] = nowMs
	rec.updatedAtMs = nowMs

	cheer := RoomCheerEvent{
		Code:         rec.code,
		Side:         normalizedSide,
		SenderUserID: userID,
		SenderName:   displayName,
		CheerSeq:     rec.cheerSeq,
		CheerP1:      rec.cheerP1,
		CheerP2:      rec.cheerP2,
		EnergyGain:   CheerEnergyGain,
		HealPct:      CheerHealPct,
		TsMs:         nowMs,
	}
	view := rec.snapshotLocked()
	rec.broadcastLocked("room_cheer", cheer)
	return &cheer, &view, nil
}

// Finish 原子结束对局（先到先得，不改排位）：校验最短耗时与时长、在释放锁后先发放每日限额奖励（按本地时区 00:00 重置），再广播 room_finish。
func (s *Service) Finish(code string, userID int64, req FinishRequest) (*RoomView, error) {
	if !IsValidRoomCode(code) {
		return nil, ErrRoomNotFound
	}
	winnerSlot := strings.ToLower(strings.TrimSpace(req.WinnerSlot))
	if winnerSlot != "p1" && winnerSlot != "p2" {
		return nil, fmt.Errorf("%w: winnerSlot 必须为 p1 或 p2", ErrInvalidInput)
	}
	reason := strings.ToLower(strings.TrimSpace(req.Reason))
	if reason != "ko" && reason != "timeout" {
		return nil, fmt.Errorf("%w: reason 必须为 ko 或 timeout", ErrInvalidInput)
	}
	if math.IsNaN(req.DurationSec) || math.IsInf(req.DurationSec, 0) || req.DurationSec < 0 || req.DurationSec > MaxFinishDurationSec {
		return nil, fmt.Errorf("%w: durationSec 超出合法范围", ErrInvalidInput)
	}

	nowMs := s.Now().UnixMilli()
	s.mu.Lock()

	rec, ok := s.rooms[code]
	if !ok || rec.status == StatusClosed {
		s.mu.Unlock()
		return nil, ErrRoomNotFound
	}
	isHost := rec.host.UserID == userID
	isGuest := rec.guest != nil && rec.guest.UserID == userID && !rec.guestLeft
	if !isHost && !isGuest {
		s.mu.Unlock()
		return nil, ErrNotParticipant
	}

	// 原子先到先得：若对局已结算则直接幂等返回首笔结果，若结果冲突则记录告警
	if rec.status == StatusFinished && rec.finishResult != nil {
		if rec.finishResult.WinnerSlot != winnerSlot {
			log.Printf("WARN room finish winner conflict ignored: code=%s duelID=%s userID=%d reportedWinner=%s keptWinner=%s", code, rec.duelID, userID, winnerSlot, rec.finishResult.WinnerSlot)
		}
		view := rec.snapshotLocked()
		s.mu.Unlock()
		return &view, nil
	}
	if rec.starting || rec.finishing {
		s.mu.Unlock()
		return nil, ErrInvalidState
	}
	if rec.status != StatusFighting {
		s.mu.Unlock()
		return nil, ErrNotFighting
	}
	if nowMs-rec.startedAtMs < MinFinishElapsedMs || req.DurationSec < MinFinishDurationSec {
		s.mu.Unlock()
		return nil, ErrTooFastFinish
	}

	rec.finishing = true
	finishingHeld := true
	defer func() {
		if !finishingHeld {
			return
		}
		s.mu.Lock()
		if cur, exists := s.rooms[code]; exists && cur == rec {
			cur.finishing = false
		}
		s.mu.Unlock()
	}()
	wasGuestLeft := rec.guestLeft
	hostID := rec.host.UserID
	var guestID int64
	if rec.guest != nil && !wasGuestLeft {
		guestID = rec.guest.UserID
	}
	duelID := rec.duelID
	matchSeed := rec.seed
	finishResult := &RoomFinishResult{
		WinnerSlot:   winnerSlot,
		Reason:       reason,
		DurationSec:  req.DurationSec,
		CheerP1:      rec.cheerP1,
		CheerP2:      rec.cheerP2,
		FinishedAtMs: nowMs,
	}
	s.mu.Unlock()

	refID := roomDuelRefID(code, duelID, matchSeed)
	// 先发放对局奖励（不持有 s.mu 执行 SQLite I/O）；若挑战者中途主动退赛，留场的房主仍正常领奖。
	if err := s.grantRoomMatchRewards(context.Background(), code, duelID, matchSeed, refID, hostID, guestID, winnerSlot, nowMs); err != nil {
		log.Printf("ERROR room grant match rewards failed: code=%s duelID=%s seed=%d refID=%s hostID=%d guestID=%d err=%v", code, duelID, matchSeed, refID, hostID, guestID, err)
		return nil, fmt.Errorf("发放对局奖励失败: %w", err)
	}

	s.mu.Lock()
	cur, exists := s.rooms[code]
	if !exists || cur != rec || rec.status == StatusClosed {
		s.mu.Unlock()
		return nil, ErrRoomNotFound
	}
	rec.finishing = false
	finishingHeld = false
	rec.status = StatusFinished
	rec.finishResult = finishResult
	if rec.guestLeft {
		rec.guest = nil
		rec.guestLeft = false
	} else if rec.guest != nil {
		rec.guest.Ready = false
	}
	rec.updatedAtMs = nowMs

	view := rec.snapshotLocked()
	rec.broadcastLocked("room_finish", view)
	s.mu.Unlock()
	return &view, nil
}

func (s *Service) roomDayStartMs(snap *catalog.Snapshot, nowMs int64) int64 {
	tzName := "Asia/Shanghai"
	if snap != nil && snap.QuizBank != nil {
		if trimmed := strings.TrimSpace(snap.QuizBank.AcademicYear.Timezone); trimmed != "" {
			tzName = trimmed
		}
	}
	loc, err := time.LoadLocation(tzName)
	if err != nil {
		loc = time.FixedZone("CST", 8*3600)
	}
	t := time.UnixMilli(nowMs).In(loc)
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, loc).UnixMilli()
}

func (s *Service) grantRoomMatchRewards(
	ctx context.Context,
	code, duelID string,
	seed uint32,
	refID string,
	hostID, guestID int64,
	winnerSlot string,
	nowMs int64,
) error {
	snap := s.catalog.Snapshot()
	seasonCfg := snap.Progression.Season
	dayStart := s.roomDayStartMs(snap, nowMs)
	if refID == "" {
		refID = roomDuelRefID(code, duelID, seed)
	}

	tx, err := s.sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin room reward tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	awardOne := func(uid int64, won bool) error {
		if uid <= 0 {
			return nil
		}
		var todayCount int
		if err := tx.QueryRowContext(ctx, `
			SELECT COUNT(DISTINCT ref_id) FROM currency_ledger
			WHERE user_id = ? AND reason IN ('room_win', 'room_loss') AND created_at >= ?
		`, uid, dayStart).Scan(&todayCount); err != nil {
			return fmt.Errorf("count daily room rewards for user %d: %w", uid, err)
		}
		if todayCount >= MaxRewardedRoomDuels {
			return nil
		}
		credits := seasonCfg.MatchCreditsLos
		alloy := seasonCfg.MatchAlloyLoss
		reason := "room_loss"
		if won {
			credits = seasonCfg.MatchCreditsWin
			alloy = seasonCfg.MatchAlloyWin
			reason = "room_win"
		}
		if credits <= 0 && alloy <= 0 {
			return nil
		}
		res, err := tx.ExecContext(ctx, `
			UPDATE wallets SET credits = credits + ?, alloy = alloy + ?, updated_at = ? WHERE user_id = ?
		`, credits, alloy, nowMs, uid)
		if err != nil {
			return fmt.Errorf("credit room reward for user %d: %w", uid, err)
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return fmt.Errorf("room reward rows affected for user %d: %w", uid, err)
		}
		if affected != 1 {
			return fmt.Errorf("wallet not found for user %d", uid)
		}
		var balCredits, balAlloy int
		if err := tx.QueryRowContext(ctx, `SELECT credits, alloy FROM wallets WHERE user_id = ?`, uid).Scan(&balCredits, &balAlloy); err != nil {
			return fmt.Errorf("query wallet after room reward for user %d: %w", uid, err)
		}
		if credits > 0 {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
				VALUES (?, 'credits', ?, ?, ?, ?, ?)
			`, uid, credits, balCredits, reason, refID, nowMs); err != nil {
				return fmt.Errorf("insert room credits ledger for user %d: %w", uid, err)
			}
		}
		if alloy > 0 {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
				VALUES (?, 'alloy', ?, ?, ?, ?, ?)
			`, uid, alloy, balAlloy, reason, refID, nowMs); err != nil {
				return fmt.Errorf("insert room alloy ledger for user %d: %w", uid, err)
			}
		}
		return nil
	}
	if err := awardOne(hostID, winnerSlot == "p1"); err != nil {
		return err
	}
	if err := awardOne(guestID, winnerSlot == "p2"); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit room reward tx: %w", err)
	}
	return nil
}

// Leave 处理成员离开：房主离开会关闭房间并通知所有订阅者（对战中退回未主动离场的挑战者 1 格燃料）；挑战者离开按状态清空槽位或标记离线。
func (s *Service) Leave(code string, userID int64) (bool, error) {
	if !IsValidRoomCode(code) {
		return false, ErrRoomNotFound
	}

	nowMs := s.Now().UnixMilli()
	var refundGuestID int64
	var refundHostID int64
	var refundDuelID string
	var refundRefID string

	s.mu.Lock()
	rec, ok := s.rooms[code]
	if !ok || rec.status == StatusClosed {
		s.mu.Unlock()
		return false, ErrRoomNotFound
	}
	if rec.starting || rec.finishing {
		s.mu.Unlock()
		return false, ErrInvalidState
	}

	if rec.host.UserID == userID {
		if rec.status == StatusFighting && rec.guest != nil && !rec.guestLeft && rec.guest.UserID > 0 {
			refundHostID = rec.host.UserID
			refundGuestID = rec.guest.UserID
			refundDuelID = rec.duelID
			refundRefID = roomDuelRefID(code, rec.duelID, rec.seed)
		}
		s.closeRoomLocked(code, "host_left")
		s.mu.Unlock()

		if refundGuestID > 0 {
			if err := s.refundUsersFuelTx(context.Background(), []int64{refundGuestID}, refundRefID, "room_duel_refund", nowMs); err != nil {
				log.Printf("ERROR room refund guest fuel failed on host_left: code=%s duelID=%s refID=%s hostID=%d guestID=%d err=%v", code, refundDuelID, refundRefID, refundHostID, refundGuestID, err)
			}
		}
		return true, nil
	}

	if rec.guest != nil && rec.guest.UserID == userID {
		if rec.status == StatusWaiting || rec.status == StatusFinished {
			rec.guest = nil
			rec.guestLeft = false
		} else if rec.status == StatusFighting {
			if rec.guestLeft {
				s.mu.Unlock()
				return false, nil
			}
			rec.guestLeft = true
		}
		rec.updatedAtMs = nowMs
		view := rec.snapshotLocked()
		rec.broadcastLocked("room_update", view)
		s.mu.Unlock()
		return false, nil
	}

	s.mu.Unlock()
	return false, nil
}

// Subscribe 订阅指定房间的 SSE 事件流，并返回初始 RoomView 快照与幂等取消订阅函数。
func (s *Service) Subscribe(code string) (<-chan sseEvent, RoomView, func(), error) {
	if !IsValidRoomCode(code) {
		return nil, RoomView{}, nil, ErrRoomNotFound
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	rec, ok := s.rooms[code]
	if !ok || rec.status == StatusClosed {
		return nil, RoomView{}, nil, ErrRoomNotFound
	}

	sub := &subscriber{ch: make(chan sseEvent, SubscriberBufferSize)}
	rec.subscribers[sub] = struct{}{}
	initial := rec.snapshotLocked()

	unsubscribe := func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		cur, exists := s.rooms[code]
		if !exists || cur != rec {
			return
		}
		delete(cur.subscribers, sub)
	}
	return sub.ch, initial, unsubscribe, nil
}

func (s *Service) closeRoomLocked(code, reason string) {
	rec, ok := s.rooms[code]
	if !ok {
		return
	}
	rec.status = StatusClosed
	delete(s.rooms, code)

	subs := rec.subscribers
	rec.subscribers = nil
	if len(subs) == 0 {
		return
	}
	raw, _ := json.Marshal(map[string]any{
		"code":   code,
		"reason": reason,
	})
	evt := sseEvent{Event: "room_closed", Data: raw}
	for sub := range subs {
		sub.send(evt)
		close(sub.ch)
	}
}

func (s *Service) generateUniqueCodeLocked() (string, error) {
	for i := 0; i < 128; i++ {
		n, err := rand.Int(rand.Reader, roomCodeRangeUpper)
		if err != nil {
			return "", fmt.Errorf("generate room code: %w", err)
		}
		code := fmt.Sprintf("%04d", 1000+n.Int64())
		if _, exists := s.rooms[code]; !exists {
			return code, nil
		}
	}
	return "", ErrCodeExhausted
}

func generateRoomSeed() (uint32, error) {
	var b [4]byte
	if _, err := rand.Read(b[:]); err != nil {
		return 0, fmt.Errorf("generate room seed: %w", err)
	}
	v := binary.LittleEndian.Uint32(b[:])
	if v == 0 {
		return 1, nil
	}
	return v, nil
}

func generateDuelID() (string, error) {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("generate room duel id: %w", err)
	}
	return hex.EncodeToString(b), nil
}

func roomDuelRefID(code, duelID string, seed uint32) string {
	if strings.TrimSpace(duelID) != "" {
		return fmt.Sprintf("room:%s:%s", code, duelID)
	}
	return fmt.Sprintf("room:%s:%d", code, seed)
}

func (s *Service) loadOwnedSlot(ctx context.Context, userID int64, displayName, rawMechaID string, allowFallback bool) (RoomSlot, error) {
	snap := s.catalog.Snapshot()
	prog := snap.Progression

	mechaID := strings.TrimSpace(rawMechaID)
	if mechaID == "" && allowFallback {
		activeID, err := s.resolveActiveMechaID(ctx, userID, prog.StarterKit.MechaID)
		if err != nil {
			return RoomSlot{}, err
		}
		mechaID = activeID
	}
	if mechaID == "" {
		return RoomSlot{}, fmt.Errorf("%w: 缺少 mechaId", ErrInvalidInput)
	}
	if _, ok := snap.Mechas.Mechas[mechaID]; !ok {
		return RoomSlot{}, fmt.Errorf("%w: mechaId=%s", ErrInvalidMecha, mechaID)
	}

	var level, star int
	var chip1, chip2 string
	err := s.sqlDB.QueryRowContext(ctx, `
		SELECT level, star, chip_slot_1, chip_slot_2
		FROM user_mechas
		WHERE user_id = ? AND mecha_id = ?
	`, userID, mechaID).Scan(&level, &star, &chip1, &chip2)
	if err == sql.ErrNoRows {
		return RoomSlot{}, ErrMechaNotOwned
	}
	if err != nil {
		return RoomSlot{}, fmt.Errorf("query owned mecha: %w", err)
	}

	mods := progression.ComputeCombatModifiers(prog, level, star, []string{chip1, chip2})
	return RoomSlot{
		UserID:      userID,
		DisplayName: displayName,
		MechaID:     mechaID,
		Level:       level,
		Star:        star,
		Modifiers:   mods,
		Ready:       false,
	}, nil
}

func (s *Service) resolveActiveMechaID(ctx context.Context, userID int64, fallback string) (string, error) {
	var active string
	if err := s.sqlDB.QueryRowContext(ctx, `SELECT active_mecha_id FROM users WHERE id = ?`, userID).Scan(&active); err == nil && active != "" {
		return active, nil
	}
	var equipped string
	if err := s.sqlDB.QueryRowContext(ctx, `
		SELECT mecha_id FROM user_mechas WHERE user_id = ? ORDER BY is_equipped DESC, obtained_at ASC LIMIT 1
	`, userID).Scan(&equipped); err == nil && equipped != "" {
		return equipped, nil
	}
	return fallback, nil
}
