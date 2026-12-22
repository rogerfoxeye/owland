package room

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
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
	CheerCapPerSide      = 12
	CheerCooldownMs      = int64(3000)
	CheerEnergyGain      = 14
	CheerHealPct         = 0.03
	SubscriberBufferSize = 32
	SSEKeepaliveInterval = 15 * time.Second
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
	ErrCheerCapped     = errors.New("该方本局应援次数已达上限")
	ErrCodeExhausted   = errors.New("暂时无法分配房间号，请稍后重试")
	roomCodeRegexp     = regexp.MustCompile(`^[0-9]{4}$`)
	roomCodeRangeUpper = big.NewInt(9000)
)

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
	Host         RoomSlot          `json:"host"`
	Guest        *RoomSlot         `json:"guest"`
	GuestLeft    bool              `json:"guestLeft,omitempty"`
	Seed         uint32            `json:"seed"`
	CheerP1      int               `json:"cheerP1"`
	CheerP2      int               `json:"cheerP2"`
	CheerSeq     int               `json:"cheerSeq"`
	CheerCap     int               `json:"cheerCap"`  // 12
	CheerCdMs    int64             `json:"cheerCdMs"` // 3000
	StartedAtMs  int64             `json:"startedAtMs"`
	UpdatedAtMs  int64             `json:"updatedAtMs"`
	FinishResult *RoomFinishResult `json:"finishResult"`
	ViewerCount  int               `json:"viewerCount"`
}

type RoomSummary struct {
	Code         string `json:"code"`
	Status       string `json:"status"`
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
	EnergyGain   int     `json:"energyGain"` // 14
	HealPct      float64 `json:"healPct"`    // 0.03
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
	host              RoomSlot
	guest             *RoomSlot
	guestLeft         bool
	seed              uint32
	cheerP1           int
	cheerP2           int
	cheerSeq          int
	lastCheerAtByUser map[int64]int64
	startedAtMs       int64
	updatedAtMs       int64
	finishResult      *RoomFinishResult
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

func (rec *roomRecord) snapshotLocked() RoomView {
	var guest *RoomSlot
	if rec.guest != nil {
		cp := cloneSlot(*rec.guest)
		guest = &cp
	}
	var finish *RoomFinishResult
	if rec.finishResult != nil {
		cp := *rec.finishResult
		finish = &cp
	}
	return RoomView{
		Code:         rec.code,
		Status:       rec.status,
		Host:         cloneSlot(rec.host),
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
	sum := RoomSummary{
		Code:        rec.code,
		Status:      rec.status,
		HostName:    rec.host.DisplayName,
		HostMechaID: rec.host.MechaID,
		HostLevel:   rec.host.Level,
		HostStar:    rec.host.Star,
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

// Service 管理局域网友谊房间对决的内存状态、SSE 订阅广播与机甲属性快照校验。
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

func (s *Service) cleanupExpiredLocked(nowMs int64) int {
	ttl := s.IdleTTL
	if ttl <= 0 {
		ttl = RoomIdleTTL
	}
	ttlMs := ttl.Milliseconds()
	closed := 0
	for code, rec := range s.rooms {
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

// Create 创建新的 4 位数字房间号友谊房间，自动关闭该房主先前 waiting/finished 的旧房间。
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

	s.mu.Lock()
	defer s.mu.Unlock()

	// 先关闭同一房主之前处于 waiting / finished 的旧房间，防止堆积
	for code, rec := range s.rooms {
		if rec.host.UserID == userID && (rec.status == StatusWaiting || rec.status == StatusFinished) {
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
	if rec.status == StatusFighting {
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
	if rec.status == StatusFighting {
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
	if rec.status != StatusWaiting && rec.status != StatusFinished {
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
	if rec.status != StatusWaiting && rec.status != StatusFinished {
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
	if rec.status != StatusWaiting && rec.status != StatusFinished {
		return nil, ErrInvalidState
	}

	rec.guest.Ready = ready
	rec.updatedAtMs = nowMs
	view := rec.snapshotLocked()
	rec.broadcastLocked("room_update", view)
	return &view, nil
}

// Start 由房主发起友谊对战，生成全新随机种子并重置应援计数（零燃料消耗、零钱包/排位变更）。
func (s *Service) Start(code string, userID int64) (*RoomView, error) {
	if !IsValidRoomCode(code) {
		return nil, ErrRoomNotFound
	}

	seed, err := generateRoomSeed()
	if err != nil {
		return nil, err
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
	if rec.guest == nil {
		return nil, ErrGuestRequired
	}
	if rec.status != StatusWaiting && rec.status != StatusFinished {
		return nil, ErrInvalidState
	}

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
	return &view, nil
}

// Cheer 在对战期间为 p1/p2 发送应援，强制执行单用户 3000ms 冷却与每方每局 12 次上限。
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
	if rec.status != StatusFighting {
		return nil, nil, ErrNotFighting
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

// Finish 原子结束对局（先到先得，零钱包/排位/燃料改动），重置挑战者准备状态。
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
	defer s.mu.Unlock()

	rec, ok := s.rooms[code]
	if !ok || rec.status == StatusClosed {
		return nil, ErrRoomNotFound
	}
	isHost := rec.host.UserID == userID
	isGuest := rec.guest != nil && rec.guest.UserID == userID
	if !isHost && !isGuest {
		return nil, ErrNotParticipant
	}

	// 原子先到先得：若对局已结算则直接幂等返回首笔结果
	if rec.status == StatusFinished && rec.finishResult != nil {
		view := rec.snapshotLocked()
		return &view, nil
	}
	if rec.status != StatusFighting {
		return nil, ErrNotFighting
	}

	rec.status = StatusFinished
	rec.finishResult = &RoomFinishResult{
		WinnerSlot:   winnerSlot,
		Reason:       reason,
		DurationSec:  req.DurationSec,
		CheerP1:      rec.cheerP1,
		CheerP2:      rec.cheerP2,
		FinishedAtMs: nowMs,
	}
	if rec.guestLeft {
		rec.guest = nil
		rec.guestLeft = false
	} else if rec.guest != nil {
		rec.guest.Ready = false
	}
	rec.updatedAtMs = nowMs

	view := rec.snapshotLocked()
	rec.broadcastLocked("room_finish", view)
	return &view, nil
}

// Leave 处理成员离开：房主离开会关闭房间并通知所有订阅者；挑战者离开按状态清空槽位或标记离线。
func (s *Service) Leave(code string, userID int64) (bool, error) {
	if !IsValidRoomCode(code) {
		return false, ErrRoomNotFound
	}

	nowMs := s.Now().UnixMilli()
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, ok := s.rooms[code]
	if !ok || rec.status == StatusClosed {
		return false, ErrRoomNotFound
	}

	if rec.host.UserID == userID {
		s.closeRoomLocked(code, "host_left")
		return true, nil
	}

	if rec.guest != nil && rec.guest.UserID == userID {
		if rec.status == StatusWaiting || rec.status == StatusFinished {
			rec.guest = nil
			rec.guestLeft = false
		} else if rec.status == StatusFighting {
			rec.guestLeft = true
		}
		rec.updatedAtMs = nowMs
		view := rec.snapshotLocked()
		rec.broadcastLocked("room_update", view)
		return false, nil
	}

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
