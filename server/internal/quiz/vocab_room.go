package quiz

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"owland/server/internal/auth"
)

var (
	ErrVocabRoomNotFound       = errors.New("房间不存在或已关闭")
	ErrVocabRoomFull           = errors.New("房间已满，请加入其他房间或新建房间")
	ErrVocabRoomLimit          = errors.New("当前活跃房间已达上限，请稍后再试")
	ErrVocabRoomNotHost        = errors.New("仅房主可执行该操作")
	ErrVocabRoomNotGuest       = errors.New("仅受邀挑战者可切换准备状态")
	ErrVocabRoomNotParticipant = errors.New("你不在该房间中")
	ErrVocabRoomGuestRequired  = errors.New("需等待好友加入房间后才能开始")
	ErrVocabRoomGuestNotReady  = errors.New("请等待好友点击「准备」后再开战")
	ErrVocabRoomInvalidState   = errors.New("当前房间状态不支持该操作")
)

const (
	vocabRoomMaxActive        = 64
	vocabRoomIdleTTL          = 20 * time.Minute
	vocabRoomTickInterval     = 50 * time.Millisecond
	vocabRoomSyncEveryTicks   = 3 // ~150ms per snapshot
	vocabRoomKeepalive        = 15 * time.Second
	vocabRoomWorldWidth       = 1000.0
	vocabRoomLeftNestX        = 76.0
	vocabRoomRightNestX       = 924.0
	vocabRoomMatchDurationSec = 120.0
	vocabRoomDoubleGrowthLeft = 45.0
	vocabRoomMaxHP            = 1000
	vocabRoomMaxEnergy        = 100
	vocabRoomMinAnswerGapMs   = 140
	vocabRoomMaxUnitsPerSide  = 32
)

type vocabDinoSpec struct {
	Kind        string
	Tier        int
	HP          int
	Atk         int
	Speed       float64
	Range       float64
	AtkCooldown float64
	Flying      bool
	Cleave      bool
}

var vocabDinoSpecs = []vocabDinoSpec{
	{Kind: "stegosaurus", Tier: 1, HP: 105, Atk: 20, Speed: 72, Range: 42, AtkCooldown: 0.92, Flying: false, Cleave: false},
	{Kind: "triceratops", Tier: 2, HP: 220, Atk: 31, Speed: 56, Range: 46, AtkCooldown: 1.02, Flying: false, Cleave: false},
	{Kind: "pterodactyl", Tier: 3, HP: 148, Atk: 37, Speed: 96, Range: 132, AtkCooldown: 0.84, Flying: true, Cleave: false},
	{Kind: "trex", Tier: 4, HP: 365, Atk: 60, Speed: 50, Range: 62, AtkCooldown: 1.12, Flying: false, Cleave: true},
}

func vocabSpecForStreak(streak int) vocabDinoSpec {
	switch {
	case streak >= 7:
		return vocabDinoSpecs[3]
	case streak >= 5:
		return vocabDinoSpecs[2]
	case streak >= 3:
		return vocabDinoSpecs[1]
	default:
		return vocabDinoSpecs[0]
	}
}

type VocabRoomPlayer struct {
	UserID      int64  `json:"userId"`
	DisplayName string `json:"displayName"`
	Ready       bool   `json:"ready"`
}

type VocabRoomSummary struct {
	Code        string `json:"code"`
	HostName    string `json:"hostName"`
	UnitOrder   int    `json:"unitOrder"`
	UnitLabel   string `json:"unitLabel"`
	PromptMode  string `json:"promptMode"`
	Status      string `json:"status"` // "waiting" | "playing" | "finished"
	PlayerCount int    `json:"playerCount"`
	CreatedAtMs int64  `json:"createdAtMs"`
}

type VocabRoomView struct {
	Code        string           `json:"code"`
	UnitOrder   int              `json:"unitOrder"`
	UnitLabel   string           `json:"unitLabel"`
	PromptMode  string           `json:"promptMode"`
	Status      string           `json:"status"`
	Host        VocabRoomPlayer  `json:"host"`
	Guest       *VocabRoomPlayer `json:"guest,omitempty"`
	MatchID     int              `json:"matchId"`
	Winner      string           `json:"winner,omitempty"` // "left" | "right" | "draw"
	EndReason   string           `json:"endReason,omitempty"`
	UpdatedAtMs int64            `json:"updatedAtMs"`
}

type VocabRoomSideSnap struct {
	NestHP      int     `json:"nestHp"`
	NestMaxHP   int     `json:"nestMaxHp"`
	ShieldHP    int     `json:"shieldHp"`
	ShieldTimer float64 `json:"shieldTimer"`
	Energy      int     `json:"energy"`
	MaxEnergy   int     `json:"maxEnergy"`
	Streak      int     `json:"streak"`
	MaxStreak   int     `json:"maxStreak"`
	Answered    int     `json:"answered"`
	Correct     int     `json:"correct"`
	Summoned    int     `json:"summoned"`
	SkillsUsed  int     `json:"skillsUsed"`
}

type VocabRoomUnitSnap struct {
	ID         int     `json:"id"`
	Side       string  `json:"side"` // "left" | "right"
	Kind       string  `json:"kind"`
	X          float64 `json:"x"`
	LaneOffset float64 `json:"laneOffset"`
	HP         int     `json:"hp"`
	MaxHP      int     `json:"maxHp"`
	Attacking  bool    `json:"attacking"`
	HitFlash   bool    `json:"hitFlash"`
}

type VocabRoomTickSnap struct {
	MatchID      int                 `json:"matchId"`
	Seq          int                 `json:"seq"`
	TimeLeftSec  float64             `json:"timeLeftSec"`
	DoubleGrowth bool                `json:"doubleGrowth"`
	Left         VocabRoomSideSnap   `json:"left"`
	Right        VocabRoomSideSnap   `json:"right"`
	Units        []VocabRoomUnitSnap `json:"units"`
}

type VocabRoomActionEvent struct {
	MatchID   int    `json:"matchId"`
	Seq       int    `json:"seq"`
	Side      string `json:"side"`
	Kind      string `json:"kind"` // "answer" | "skill" | "double_growth"
	Correct   bool   `json:"correct,omitempty"`
	DinoKind  string `json:"dinoKind,omitempty"`
	DinoTier  int    `json:"dinoTier,omitempty"`
	Skill     string `json:"skill,omitempty"`
	Targets   []int  `json:"targets,omitempty"`
	Timestamp int64  `json:"timestampMs"`
}

type vocabSimUnit struct {
	id         int
	side       string
	spec       vocabDinoSpec
	x          float64
	laneOffset float64
	hp         int
	maxHP      int
	atk        int
	atkTimer   float64
	attackAnim float64
	hitFlash   float64
	dead       bool
}

type vocabSimProj struct {
	side   string
	x      float64
	vx     float64
	damage int
	life   float64
}

type vocabSimMeteor struct {
	side     string
	x        float64
	progress float64
	impacted bool
}

type vocabRoomBattle struct {
	matchID        int
	snapSeq        int
	timeLeftSec    float64
	doubleGrowth   bool
	left           VocabRoomSideSnap
	right          VocabRoomSideSnap
	leftLastAnsMs  int64
	rightLastAnsMs int64
	units          []*vocabSimUnit
	projectiles    []*vocabSimProj
	meteors        []*vocabSimMeteor
	nextUnitID     int
	actionSeq      int
	tickCount      int
	cancel         context.CancelFunc
}

type vocabSSEEvent struct {
	Event string
	Data  []byte
}

type vocabRoom struct {
	code        string
	unitOrder   int
	unitLabel   string
	promptMode  string
	status      string
	host        VocabRoomPlayer
	guest       *VocabRoomPlayer
	matchID     int
	winner      string
	endReason   string
	createdAt   time.Time
	updatedAt   time.Time
	battle      *vocabRoomBattle
	subscribers map[chan vocabSSEEvent]int64 // channel -> userID
}

// VocabRoomHub 管理《单词侏罗纪》联机开房间对战与 SSE 权威状态推送。
type VocabRoomHub struct {
	mu                sync.Mutex
	svc               *Service
	rooms             map[string]*vocabRoom
	userRoom          map[int64]string
	Now               func() time.Time
	KeepaliveInterval time.Duration
	TickInterval      time.Duration
}

func NewVocabRoomHub(svc *Service) *VocabRoomHub {
	return &VocabRoomHub{
		svc:               svc,
		rooms:             make(map[string]*vocabRoom),
		userRoom:          make(map[int64]string),
		Now:               time.Now,
		KeepaliveInterval: vocabRoomKeepalive,
		TickInterval:      vocabRoomTickInterval,
	}
}

// StartCleanup 启动后台定时清理过期空房/闲置房间。
func (h *VocabRoomHub) StartCleanup(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(2 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				h.reapIdleRooms()
			}
		}
	}()
}

func (h *VocabRoomHub) reapIdleRooms() {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.Now()
	for code, rm := range h.rooms {
		if now.Sub(rm.updatedAt) > vocabRoomIdleTTL {
			h.closeRoomLocked(code, rm, "idle_timeout")
		}
	}
}

// CloseAll 在服务退出时关闭全部词汇房间与 SSE 流。
func (h *VocabRoomHub) CloseAll(reason string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	count := len(h.rooms)
	for code, rm := range h.rooms {
		h.closeRoomLocked(code, rm, reason)
	}
	return count
}

func (h *VocabRoomHub) resolveUnitLabel(unitOrder int) (int, string, error) {
	if unitOrder <= 0 {
		return 0, "全部 1000 词", nil
	}
	if h.svc != nil && h.svc.catalog != nil {
		snap := h.svc.catalog.Snapshot()
		if snap.Vocab != nil {
			for _, u := range snap.Vocab.Units {
				if u.Order == unitOrder {
					return unitOrder, u.Label, nil
				}
			}
			return 0, "", fmt.Errorf("%w: 不存在的词汇关卡 unit=%d", ErrInvalidPayload, unitOrder)
		}
	}
	return unitOrder, fmt.Sprintf("第%d关", unitOrder), nil
}

func normalizePromptMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "en_to_zh", "zh_to_en", "mixed":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "mixed"
	}
}

func normalizeVocabRoomCode(raw string) string {
	return strings.TrimSpace(raw)
}

func isValidVocabRoomCode(code string) bool {
	if len(code) != 4 {
		return false
	}
	for i := 0; i < len(code); i++ {
		if code[i] < '0' || code[i] > '9' {
			return false
		}
	}
	return true
}

func (h *VocabRoomHub) generateCodeLocked() (string, error) {
	for attempt := 0; attempt < 32; attempt++ {
		n, err := cryptoRandRange(1000, 9999)
		if err != nil {
			return "", err
		}
		code := strconv.Itoa(n)
		if _, exists := h.rooms[code]; !exists {
			return code, nil
		}
	}
	return "", ErrVocabRoomLimit
}

func (rm *vocabRoom) view() VocabRoomView {
	var guestCopy *VocabRoomPlayer
	if rm.guest != nil {
		cp := *rm.guest
		guestCopy = &cp
	}
	return VocabRoomView{
		Code:        rm.code,
		UnitOrder:   rm.unitOrder,
		UnitLabel:   rm.unitLabel,
		PromptMode:  rm.promptMode,
		Status:      rm.status,
		Host:        rm.host,
		Guest:       guestCopy,
		MatchID:     rm.matchID,
		Winner:      rm.winner,
		EndReason:   rm.endReason,
		UpdatedAtMs: rm.updatedAt.UnixMilli(),
	}
}

func (rm *vocabRoom) broadcastLocked(event string, payload any) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	msg := vocabSSEEvent{Event: event, Data: data}
	critical := event != "room_tick"
	for ch := range rm.subscribers {
		select {
		case ch <- msg:
		default:
			if critical {
				// 关键生命周期事件不可丢失：腾出最旧一帧后再写入
				select {
				case <-ch:
				default:
				}
				select {
				case ch <- msg:
				default:
				}
			}
		}
	}
}

func (rm *vocabRoom) dropUserSubscribersLocked(userID int64) {
	for ch, uid := range rm.subscribers {
		if uid == userID {
			close(ch)
			delete(rm.subscribers, ch)
		}
	}
}

func (h *VocabRoomHub) closeRoomLocked(code string, rm *vocabRoom, reason string) {
	if rm.battle != nil && rm.battle.cancel != nil {
		rm.battle.cancel()
		rm.battle.cancel = nil
	}
	rm.broadcastLocked("room_closed", map[string]any{"code": code, "reason": reason})
	for ch := range rm.subscribers {
		close(ch)
		delete(rm.subscribers, ch)
	}
	if h.userRoom[rm.host.UserID] == code {
		delete(h.userRoom, rm.host.UserID)
	}
	if rm.guest != nil && h.userRoom[rm.guest.UserID] == code {
		delete(h.userRoom, rm.guest.UserID)
	}
	delete(h.rooms, code)
}

func (h *VocabRoomHub) leaveExistingLocked(userID int64) {
	oldCode, ok := h.userRoom[userID]
	if !ok {
		return
	}
	rm, exists := h.rooms[oldCode]
	if !exists {
		delete(h.userRoom, userID)
		return
	}
	h.leaveRoomLocked(oldCode, rm, userID)
}

func (h *VocabRoomHub) leaveRoomLocked(code string, rm *vocabRoom, userID int64) bool {
	if rm.host.UserID == userID {
		h.closeRoomLocked(code, rm, "host_left")
		return true
	}
	if rm.guest != nil && rm.guest.UserID == userID {
		delete(h.userRoom, userID)
		rm.dropUserSubscribersLocked(userID)
		if rm.status == "playing" && rm.battle != nil {
			// 对局中好友离开，判房主获胜并推送结束
			if rm.battle.cancel != nil {
				rm.battle.cancel()
				rm.battle.cancel = nil
			}
			rm.status = "finished"
			rm.winner = "left"
			rm.endReason = "opponent_left"
			rm.updatedAt = h.Now()
			rm.battle.snapSeq++
			snap := rm.battle.snapshot()
			rm.guest = nil
			rm.broadcastLocked("room_finish", map[string]any{
				"room":   rm.view(),
				"winner": rm.winner,
				"reason": rm.endReason,
				"battle": snap,
			})
			return false
		}
		rm.guest = nil
		rm.updatedAt = h.Now()
		rm.broadcastLocked("room_update", map[string]any{"room": rm.view()})
		return false
	}
	return false
}

func (h *VocabRoomHub) List() []VocabRoomSummary {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make([]VocabRoomSummary, 0, len(h.rooms))
	for _, rm := range h.rooms {
		if rm.status != "waiting" {
			continue
		}
		count := 1
		if rm.guest != nil {
			count = 2
		}
		out = append(out, VocabRoomSummary{
			Code:        rm.code,
			HostName:    rm.host.DisplayName,
			UnitOrder:   rm.unitOrder,
			UnitLabel:   rm.unitLabel,
			PromptMode:  rm.promptMode,
			Status:      rm.status,
			PlayerCount: count,
			CreatedAtMs: rm.createdAt.UnixMilli(),
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAtMs > out[j].CreatedAtMs
	})
	return out
}

func (h *VocabRoomHub) Create(userID int64, displayName string, unitOrder int, promptMode string) (VocabRoomView, error) {
	resolvedUnit, unitLabel, err := h.resolveUnitLabel(unitOrder)
	if err != nil {
		return VocabRoomView{}, err
	}
	mode := normalizePromptMode(promptMode)

	h.mu.Lock()
	defer h.mu.Unlock()

	h.leaveExistingLocked(userID)
	if len(h.rooms) >= vocabRoomMaxActive {
		return VocabRoomView{}, ErrVocabRoomLimit
	}
	code, err := h.generateCodeLocked()
	if err != nil {
		return VocabRoomView{}, err
	}
	now := h.Now()
	rm := &vocabRoom{
		code:        code,
		unitOrder:   resolvedUnit,
		unitLabel:   unitLabel,
		promptMode:  mode,
		status:      "waiting",
		host:        VocabRoomPlayer{UserID: userID, DisplayName: displayName, Ready: true},
		createdAt:   now,
		updatedAt:   now,
		subscribers: make(map[chan vocabSSEEvent]int64),
	}
	h.rooms[code] = rm
	h.userRoom[userID] = code
	return rm.view(), nil
}

func (h *VocabRoomHub) Join(rawCode string, userID int64, displayName string) (VocabRoomView, error) {
	code := normalizeVocabRoomCode(rawCode)
	if !isValidVocabRoomCode(code) {
		return VocabRoomView{}, ErrVocabRoomNotFound
	}
	h.mu.Lock()
	defer h.mu.Unlock()

	rm, exists := h.rooms[code]
	if !exists {
		return VocabRoomView{}, ErrVocabRoomNotFound
	}
	if rm.host.UserID == userID {
		rm.host.DisplayName = displayName
		return rm.view(), nil
	}
	if rm.guest != nil && rm.guest.UserID == userID {
		rm.guest.DisplayName = displayName
		return rm.view(), nil
	}
	if rm.status != "waiting" {
		return VocabRoomView{}, ErrVocabRoomInvalidState
	}
	if rm.guest != nil {
		return VocabRoomView{}, ErrVocabRoomFull
	}

	h.leaveExistingLocked(userID)
	rm, exists = h.rooms[code]
	if !exists {
		return VocabRoomView{}, ErrVocabRoomNotFound
	}
	rm.guest = &VocabRoomPlayer{UserID: userID, DisplayName: displayName, Ready: true}
	rm.updatedAt = h.Now()
	h.userRoom[userID] = code
	view := rm.view()
	rm.broadcastLocked("room_update", map[string]any{"room": view})
	return view, nil
}

func (h *VocabRoomHub) UpdateConfig(rawCode string, userID int64, unitOrder int, promptMode string) (VocabRoomView, error) {
	code := normalizeVocabRoomCode(rawCode)
	resolvedUnit, unitLabel, err := h.resolveUnitLabel(unitOrder)
	if err != nil {
		return VocabRoomView{}, err
	}
	mode := normalizePromptMode(promptMode)

	h.mu.Lock()
	defer h.mu.Unlock()

	rm, exists := h.rooms[code]
	if !exists {
		return VocabRoomView{}, ErrVocabRoomNotFound
	}
	if rm.host.UserID != userID {
		return VocabRoomView{}, ErrVocabRoomNotHost
	}
	if rm.status != "waiting" {
		return VocabRoomView{}, ErrVocabRoomInvalidState
	}
	rm.unitOrder = resolvedUnit
	rm.unitLabel = unitLabel
	rm.promptMode = mode
	rm.updatedAt = h.Now()
	view := rm.view()
	rm.broadcastLocked("room_update", map[string]any{"room": view})
	return view, nil
}

func (h *VocabRoomHub) SetReady(rawCode string, userID int64, ready bool) (VocabRoomView, error) {
	code := normalizeVocabRoomCode(rawCode)
	h.mu.Lock()
	defer h.mu.Unlock()

	rm, exists := h.rooms[code]
	if !exists {
		return VocabRoomView{}, ErrVocabRoomNotFound
	}
	if rm.guest == nil || rm.guest.UserID != userID {
		return VocabRoomView{}, ErrVocabRoomNotGuest
	}
	if rm.status != "waiting" {
		return VocabRoomView{}, ErrVocabRoomInvalidState
	}
	rm.guest.Ready = ready
	rm.updatedAt = h.Now()
	view := rm.view()
	rm.broadcastLocked("room_update", map[string]any{"room": view})
	return view, nil
}

func (h *VocabRoomHub) Start(rawCode string, userID int64) (VocabRoomView, error) {
	code := normalizeVocabRoomCode(rawCode)
	h.mu.Lock()
	defer h.mu.Unlock()

	rm, exists := h.rooms[code]
	if !exists {
		return VocabRoomView{}, ErrVocabRoomNotFound
	}
	if rm.host.UserID != userID {
		return VocabRoomView{}, ErrVocabRoomNotHost
	}
	if rm.status != "waiting" {
		return VocabRoomView{}, ErrVocabRoomInvalidState
	}
	if rm.guest == nil {
		return VocabRoomView{}, ErrVocabRoomGuestRequired
	}
	if !rm.guest.Ready {
		return VocabRoomView{}, ErrVocabRoomGuestNotReady
	}

	rm.matchID++
	rm.status = "playing"
	rm.winner = ""
	rm.endReason = ""
	rm.updatedAt = h.Now()

	simCtx, cancel := context.WithCancel(context.Background())
	battle := newVocabRoomBattle(rm.matchID, cancel)
	rm.battle = battle
	view := rm.view()
	snap := battle.snapshot()
	rm.broadcastLocked("room_start", map[string]any{
		"room":   view,
		"battle": snap,
	})

	tickInterval := h.TickInterval
	if tickInterval <= 0 {
		tickInterval = vocabRoomTickInterval
	}
	go h.runBattleLoop(simCtx, code, rm.matchID, tickInterval)
	return view, nil
}

func (h *VocabRoomHub) Rematch(rawCode string, userID int64) (VocabRoomView, error) {
	code := normalizeVocabRoomCode(rawCode)
	h.mu.Lock()
	defer h.mu.Unlock()

	rm, exists := h.rooms[code]
	if !exists {
		return VocabRoomView{}, ErrVocabRoomNotFound
	}
	if rm.host.UserID != userID && (rm.guest == nil || rm.guest.UserID != userID) {
		return VocabRoomView{}, ErrVocabRoomNotParticipant
	}
	if rm.status == "waiting" {
		return rm.view(), nil
	}
	if rm.status != "finished" {
		return VocabRoomView{}, ErrVocabRoomInvalidState
	}
	rm.status = "waiting"
	rm.winner = ""
	rm.endReason = ""
	rm.battle = nil
	if rm.guest != nil {
		rm.guest.Ready = true
	}
	rm.updatedAt = h.Now()
	view := rm.view()
	rm.broadcastLocked("room_update", map[string]any{"room": view})
	return view, nil
}

func (h *VocabRoomHub) Leave(rawCode string, userID int64) (bool, error) {
	code := normalizeVocabRoomCode(rawCode)
	h.mu.Lock()
	defer h.mu.Unlock()

	rm, exists := h.rooms[code]
	if !exists {
		return true, nil
	}
	if rm.host.UserID != userID && (rm.guest == nil || rm.guest.UserID != userID) {
		return false, ErrVocabRoomNotParticipant
	}
	closed := h.leaveRoomLocked(code, rm, userID)
	return closed, nil
}

type VocabRoomActionRequest struct {
	MatchID int    `json:"matchId,omitempty"`
	Kind    string `json:"kind"` // "answer" | "skill"
	Correct bool   `json:"correct,omitempty"`
	Skill   string `json:"skill,omitempty"` // "meteor" | "shield" | "reinforce"
}

func (h *VocabRoomHub) SubmitAction(rawCode string, userID int64, req VocabRoomActionRequest) (VocabRoomTickSnap, error) {
	code := normalizeVocabRoomCode(rawCode)
	h.mu.Lock()
	defer h.mu.Unlock()

	rm, exists := h.rooms[code]
	if !exists {
		return VocabRoomTickSnap{}, ErrVocabRoomNotFound
	}
	var side string
	if rm.host.UserID == userID {
		side = "left"
	} else if rm.guest != nil && rm.guest.UserID == userID {
		side = "right"
	} else {
		return VocabRoomTickSnap{}, ErrVocabRoomNotParticipant
	}
	if rm.status != "playing" || rm.battle == nil {
		return VocabRoomTickSnap{}, ErrVocabRoomInvalidState
	}
	if req.MatchID > 0 && req.MatchID != rm.battle.matchID {
		return VocabRoomTickSnap{}, ErrVocabRoomInvalidState
	}

	rm.updatedAt = h.Now()
	nowMs := rm.updatedAt.UnixMilli()

	switch req.Kind {
	case "answer":
		evt, ok := rm.battle.applyAnswer(side, req.Correct, nowMs)
		if !ok {
			return rm.battle.snapshot(), nil
		}
		rm.battle.snapSeq++
		rm.broadcastLocked("room_action", evt)
	case "skill":
		if req.Skill != "meteor" && req.Skill != "shield" && req.Skill != "reinforce" {
			return VocabRoomTickSnap{}, fmt.Errorf("%w: 不支持的技能 %q", ErrInvalidPayload, req.Skill)
		}
		evt, ok := rm.battle.applySkill(side, req.Skill, nowMs)
		if !ok {
			return rm.battle.snapshot(), nil
		}
		rm.battle.snapSeq++
		rm.broadcastLocked("room_action", evt)
	default:
		return VocabRoomTickSnap{}, fmt.Errorf("%w: 不支持的动作类型 %q", ErrInvalidPayload, req.Kind)
	}

	snap := rm.battle.snapshot()
	rm.broadcastLocked("room_tick", snap)
	return snap, nil
}

func (h *VocabRoomHub) Subscribe(rawCode string, userID int64) (chan vocabSSEEvent, map[string]any, func(), error) {
	code := normalizeVocabRoomCode(rawCode)
	h.mu.Lock()
	defer h.mu.Unlock()

	rm, exists := h.rooms[code]
	if !exists {
		return nil, nil, nil, ErrVocabRoomNotFound
	}
	if rm.host.UserID != userID && (rm.guest == nil || rm.guest.UserID != userID) {
		return nil, nil, nil, ErrVocabRoomNotParticipant
	}

	// 每个用户在单个房间仅保留最新一条 SSE 订阅，防止多标签页堆积
	rm.dropUserSubscribersLocked(userID)
	ch := make(chan vocabSSEEvent, 32)
	rm.subscribers[ch] = userID
	initial := map[string]any{
		"room": rm.view(),
	}
	if rm.battle != nil {
		initial["battle"] = rm.battle.snapshot()
	}

	unsub := func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if cur, ok := h.rooms[code]; ok {
			if _, exists := cur.subscribers[ch]; exists {
				delete(cur.subscribers, ch)
				close(ch)
			}
		}
	}
	return ch, initial, unsub, nil
}

// ============================================================================
// 服务端权威 2D 兵线仿真引擎（与前端 VocabBattleEngine 数值完全一致）
// ============================================================================

func newVocabRoomBattle(matchID int, cancel context.CancelFunc) *vocabRoomBattle {
	makeSide := func() VocabRoomSideSnap {
		return VocabRoomSideSnap{
			NestHP:    vocabRoomMaxHP,
			NestMaxHP: vocabRoomMaxHP,
			MaxEnergy: vocabRoomMaxEnergy,
		}
	}
	return &vocabRoomBattle{
		matchID:     matchID,
		timeLeftSec: vocabRoomMatchDurationSec,
		left:        makeSide(),
		right:       makeSide(),
		nextUnitID:  1,
		cancel:      cancel,
	}
}

func (b *vocabRoomBattle) sidePtr(side string) *VocabRoomSideSnap {
	if side == "left" {
		return &b.left
	}
	return &b.right
}

func (b *vocabRoomBattle) applyAnswer(side string, correct bool, nowMs int64) (VocabRoomActionEvent, bool) {
	lastPtr := &b.leftLastAnsMs
	if side == "right" {
		lastPtr = &b.rightLastAnsMs
	}
	if *lastPtr > 0 && nowMs-*lastPtr < vocabRoomMinAnswerGapMs {
		return VocabRoomActionEvent{}, false
	}
	*lastPtr = nowMs

	b.actionSeq++
	st := b.sidePtr(side)
	st.Answered++
	evt := VocabRoomActionEvent{
		MatchID:   b.matchID,
		Seq:       b.actionSeq,
		Side:      side,
		Kind:      "answer",
		Correct:   correct,
		Timestamp: nowMs,
	}
	if !correct {
		st.Streak = 0
		return evt, true
	}
	st.Correct++
	st.Streak++
	if st.Streak > st.MaxStreak {
		st.MaxStreak = st.Streak
	}
	gain := 22
	if b.doubleGrowth {
		gain = 32
	}
	st.Energy += gain
	if st.Energy > st.MaxEnergy {
		st.Energy = st.MaxEnergy
	}
	spec := vocabSpecForStreak(st.Streak)
	statScale := 1.0
	if b.doubleGrowth {
		statScale = 1.15
	}
	b.spawnUnit(side, spec, statScale, 0)
	if b.doubleGrowth && st.Streak >= 3 {
		b.spawnUnit(side, vocabDinoSpecs[0], 1.0, 22)
	}
	evt.DinoKind = spec.Kind
	evt.DinoTier = spec.Tier
	return evt, true
}

func (b *vocabRoomBattle) applySkill(side, skill string, nowMs int64) (VocabRoomActionEvent, bool) {
	st := b.sidePtr(side)
	if st.Energy < st.MaxEnergy {
		return VocabRoomActionEvent{}, false
	}
	st.Energy = 0
	st.SkillsUsed++
	b.actionSeq++
	enemySide := "right"
	if side == "right" {
		enemySide = "left"
	}
	evt := VocabRoomActionEvent{
		MatchID:   b.matchID,
		Seq:       b.actionSeq,
		Side:      side,
		Kind:      "skill",
		Skill:     skill,
		Timestamp: nowMs,
	}

	switch skill {
	case "meteor":
		var targets []int
		for _, u := range b.units {
			if !u.dead && u.side == enemySide && len(targets) < 4 {
				targets = append(targets, int(math.Round(u.x)))
			}
		}
		for len(targets) < 3 {
			base := 540
			if enemySide == "left" {
				base = 180
			}
			targets = append(targets, base+len(targets)*115)
		}
		for i, tx := range targets {
			clamped := math.Max(120, math.Min(880, float64(tx)))
			targets[i] = int(clamped)
			b.meteors = append(b.meteors, &vocabSimMeteor{side: side, x: clamped})
		}
		evt.Targets = targets
	case "shield":
		st.ShieldHP = 240
		st.ShieldTimer = 10.5
		st.NestHP += 70
		if st.NestHP > st.NestMaxHP {
			st.NestHP = st.NestMaxHP
		}
		nestX := vocabRoomLeftNestX
		pushDir := 1.0
		if side == "right" {
			nestX = vocabRoomRightNestX
			pushDir = -1.0
		}
		for _, u := range b.units {
			if !u.dead && u.side == enemySide && math.Abs(u.x-nestX) < 190 {
				u.x += pushDir * 115
				u.hitFlash = 1
			}
		}
	case "reinforce":
		b.spawnUnit(side, vocabDinoSpecs[1], 1.0, 0)
		b.spawnUnit(side, vocabDinoSpecs[0], 1.0, 26)
		b.spawnUnit(side, vocabDinoSpecs[0], 1.0, -24)
		if b.doubleGrowth {
			b.spawnUnit(side, vocabDinoSpecs[2], 1.0, 12)
		}
	}
	return evt, true
}

func (b *vocabRoomBattle) spawnUnit(side string, spec vocabDinoSpec, statScale, xJitter float64) {
	activeCount := 0
	for _, u := range b.units {
		if !u.dead && u.side == side {
			activeCount++
		}
	}
	if activeCount >= vocabRoomMaxUnitsPerSide {
		return
	}
	st := b.sidePtr(side)
	st.Summoned++
	baseX := vocabRoomLeftNestX + 46 + xJitter
	if side == "right" {
		baseX = vocabRoomRightNestX - 46 - xJitter
	}
	hp := int(math.Round(float64(spec.HP) * statScale))
	atk := int(math.Round(float64(spec.Atk) * statScale))
	// 确定性微小纵深错位，省去随机数争锁
	offsetCycle := []float64{-11, 7, -4, 12, 2, -9}
	laneOffset := offsetCycle[b.nextUnitID%len(offsetCycle)]
	if spec.Flying {
		laneOffset = -76 - float64(b.nextUnitID%3)*5
	}
	u := &vocabSimUnit{
		id:         b.nextUnitID,
		side:       side,
		spec:       spec,
		x:          math.Max(vocabRoomLeftNestX+20, math.Min(vocabRoomRightNestX-20, baseX)),
		laneOffset: laneOffset,
		hp:         hp,
		maxHP:      hp,
		atk:        atk,
		atkTimer:   0.2,
	}
	b.nextUnitID++
	b.units = append(b.units, u)
}

func (b *vocabRoomBattle) step(dt float64) (enteredDoubleGrowth bool, winner string, endReason string) {
	b.timeLeftSec = math.Max(0, b.timeLeftSec-dt)
	if !b.doubleGrowth && b.timeLeftSec <= vocabRoomDoubleGrowthLeft {
		b.doubleGrowth = true
		enteredDoubleGrowth = true
	}

	for _, st := range []*VocabRoomSideSnap{&b.left, &b.right} {
		if st.ShieldTimer > 0 {
			st.ShieldTimer = math.Max(0, st.ShieldTimer-dt)
			if st.ShieldTimer == 0 {
				st.ShieldHP = 0
			}
		}
	}

	for _, u := range b.units {
		if u.dead {
			continue
		}
		if u.hitFlash > 0 {
			u.hitFlash = math.Max(0, u.hitFlash-dt*5)
		}
		if u.attackAnim > 0 {
			u.attackAnim = math.Max(0, u.attackAnim-dt*3.8)
		}
		if u.atkTimer > 0 {
			u.atkTimer = math.Max(0, u.atkTimer-dt)
		}

		dir := 1.0
		enemySide := "right"
		enemyNestX := vocabRoomRightNestX
		if u.side == "right" {
			dir = -1.0
			enemySide = "left"
			enemyNestX = vocabRoomLeftNestX
		}

		var nearest *vocabSimUnit
		nearestDist := math.Inf(1)
		for _, other := range b.units {
			if other.dead || other.side != enemySide {
				continue
			}
			delta := (other.x - u.x) * dir
			if delta >= -18 && delta <= u.spec.Range && math.Abs(delta) < nearestDist {
				nearestDist = math.Abs(delta)
				nearest = other
			}
		}
		distNest := (enemyNestX - u.x) * dir
		inNestRange := distNest <= u.spec.Range+16

		if nearest != nil || inNestRange {
			if u.atkTimer <= 0 {
				u.atkTimer = u.spec.AtkCooldown
				u.attackAnim = 1
				if u.spec.Flying {
					b.projectiles = append(b.projectiles, &vocabSimProj{
						side:   u.side,
						x:      u.x + dir*20,
						vx:     dir * 360,
						damage: u.atk,
						life:   0.9,
					})
				} else if nearest != nil {
					if u.spec.Cleave {
						for _, other := range b.units {
							if other.dead || other.side != enemySide {
								continue
							}
							d := (other.x - u.x) * dir
							if d >= -20 && d <= u.spec.Range+28 {
								b.damageUnit(other, u.atk)
							}
						}
					} else {
						b.damageUnit(nearest, u.atk)
					}
				} else {
					b.damageNest(enemySide, u.atk)
				}
			}
		} else {
			u.x += dir * u.spec.Speed * dt
		}
	}

	// 推进飞行投射物
	aliveProj := b.projectiles[:0]
	for _, p := range b.projectiles {
		p.x += p.vx * dt
		p.life -= dt
		enemySide := "right"
		enemyNestX := vocabRoomRightNestX
		if p.side == "right" {
			enemySide = "left"
			enemyNestX = vocabRoomLeftNestX
		}
		hit := false
		for _, u := range b.units {
			if u.dead || u.side != enemySide {
				continue
			}
			if math.Abs(u.x-p.x) <= 26 {
				b.damageUnit(u, p.damage)
				hit = true
				break
			}
		}
		if !hit && math.Abs(enemyNestX-p.x) <= 28 {
			b.damageNest(enemySide, p.damage)
			hit = true
		}
		if !hit && p.life > 0 {
			aliveProj = append(aliveProj, p)
		}
	}
	b.projectiles = aliveProj

	// 推进陨石落地伤害
	aliveMeteors := b.meteors[:0]
	for _, m := range b.meteors {
		m.progress += dt * 2.1
		if !m.impacted && m.progress >= 0.72 {
			m.impacted = true
			enemySide := "right"
			enemyNestX := vocabRoomRightNestX
			if m.side == "right" {
				enemySide = "left"
				enemyNestX = vocabRoomLeftNestX
			}
			for _, u := range b.units {
				if !u.dead && u.side == enemySide && math.Abs(u.x-m.x) <= 135 {
					b.damageUnit(u, 125)
				}
			}
			if math.Abs(enemyNestX-m.x) <= 125 {
				b.damageNest(enemySide, 55)
			}
		}
		if m.progress < 1.35 {
			aliveMeteors = append(aliveMeteors, m)
		}
	}
	b.meteors = aliveMeteors

	// 清理阵亡单位
	aliveUnits := b.units[:0]
	for _, u := range b.units {
		if !u.dead {
			aliveUnits = append(aliveUnits, u)
		}
	}
	b.units = aliveUnits

	if b.left.NestHP <= 0 || b.right.NestHP <= 0 {
		endReason = "nest_destroyed"
		switch {
		case b.left.NestHP <= 0 && b.right.NestHP <= 0:
			winner = "draw"
		case b.right.NestHP <= 0:
			winner = "left"
		default:
			winner = "right"
		}
	} else if b.timeLeftSec <= 0 {
		endReason = "timeout"
		switch {
		case b.left.NestHP > b.right.NestHP:
			winner = "left"
		case b.right.NestHP > b.left.NestHP:
			winner = "right"
		default:
			winner = "draw"
		}
	}
	return enteredDoubleGrowth, winner, endReason
}

func (b *vocabRoomBattle) damageUnit(u *vocabSimUnit, amount int) {
	u.hp -= amount
	u.hitFlash = 1
	if u.hp <= 0 {
		u.dead = true
	}
}

func (b *vocabRoomBattle) damageNest(side string, amount int) {
	st := b.sidePtr(side)
	dmg := amount
	if st.ShieldHP > 0 && st.ShieldTimer > 0 {
		absorbed := dmg
		if absorbed > st.ShieldHP {
			absorbed = st.ShieldHP
		}
		st.ShieldHP -= absorbed
		dmg -= absorbed
		if st.ShieldHP <= 0 {
			st.ShieldTimer = 0
		}
	}
	if dmg > 0 {
		st.NestHP -= dmg
		if st.NestHP < 0 {
			st.NestHP = 0
		}
	}
}

func (b *vocabRoomBattle) snapshot() VocabRoomTickSnap {
	units := make([]VocabRoomUnitSnap, 0, len(b.units))
	for _, u := range b.units {
		if u.dead {
			continue
		}
		units = append(units, VocabRoomUnitSnap{
			ID:         u.id,
			Side:       u.side,
			Kind:       u.spec.Kind,
			X:          math.Round(u.x*10) / 10,
			LaneOffset: u.laneOffset,
			HP:         u.hp,
			MaxHP:      u.maxHP,
			Attacking:  u.attackAnim > 0.35,
			HitFlash:   u.hitFlash > 0.22,
		})
	}
	return VocabRoomTickSnap{
		MatchID:      b.matchID,
		Seq:          b.snapSeq,
		TimeLeftSec:  math.Round(b.timeLeftSec*10) / 10,
		DoubleGrowth: b.doubleGrowth,
		Left:         b.left,
		Right:        b.right,
		Units:        units,
	}
}

func (h *VocabRoomHub) runBattleLoop(ctx context.Context, code string, matchID int, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	dt := interval.Seconds()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			h.mu.Lock()
			rm, ok := h.rooms[code]
			if !ok || rm.status != "playing" || rm.battle == nil || rm.battle.matchID != matchID {
				h.mu.Unlock()
				return
			}
			enteredDouble, winner, endReason := rm.battle.step(dt)
			rm.battle.tickCount++
			if enteredDouble {
				rm.battle.actionSeq++
				rm.broadcastLocked("room_action", VocabRoomActionEvent{
					MatchID:   matchID,
					Seq:       rm.battle.actionSeq,
					Side:      "left",
					Kind:      "double_growth",
					Timestamp: h.Now().UnixMilli(),
				})
			}
			if winner != "" {
				rm.status = "finished"
				rm.winner = winner
				rm.endReason = endReason
				rm.updatedAt = h.Now()
				rm.battle.snapSeq++
				snap := rm.battle.snapshot()
				cancel := rm.battle.cancel
				rm.battle.cancel = nil
				rm.broadcastLocked("room_finish", map[string]any{
					"room":   rm.view(),
					"winner": winner,
					"reason": endReason,
					"battle": snap,
				})
				h.mu.Unlock()
				if cancel != nil {
					cancel()
				}
				return
			}
			if rm.battle.tickCount%vocabRoomSyncEveryTicks == 0 {
				rm.battle.snapSeq++
				rm.broadcastLocked("room_tick", rm.battle.snapshot())
			}
			h.mu.Unlock()
		}
	}
}

// ============================================================================
// HTTP + SSE 路由挂载（挂载在 quiz.Handler 上）
// ============================================================================

func vocabDisplayName(u *auth.User) string {
	if u == nil {
		return "机师"
	}
	if s := strings.TrimSpace(u.DisplayName); s != "" {
		return s
	}
	if s := strings.TrimSpace(u.Username); s != "" {
		return s
	}
	return fmt.Sprintf("机师%d", u.ID)
}

func writeVocabRoomError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrVocabRoomNotFound):
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "vocab_room_not_found", "message": err.Error()})
	case errors.Is(err, ErrVocabRoomFull):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "vocab_room_full", "message": err.Error()})
	case errors.Is(err, ErrVocabRoomLimit):
		writeJSON(w, http.StatusTooManyRequests, map[string]any{"error": "vocab_room_limit", "message": err.Error()})
	case errors.Is(err, ErrVocabRoomNotHost), errors.Is(err, ErrVocabRoomNotGuest), errors.Is(err, ErrVocabRoomNotParticipant):
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "vocab_room_forbidden", "message": err.Error()})
	case errors.Is(err, ErrVocabRoomGuestRequired), errors.Is(err, ErrVocabRoomGuestNotReady), errors.Is(err, ErrVocabRoomInvalidState):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "vocab_room_invalid_state", "message": err.Error()})
	case errors.Is(err, ErrInvalidPayload):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "QUIZ_INVALID_PAYLOAD", "message": err.Error()})
	default:
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal_error", "message": "房间服务处理失败"})
	}
}

func (h *Handler) handleVocabRoomList(w http.ResponseWriter, r *http.Request) {
	if _, ok := auth.UserFromContext(r.Context()); !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rooms": h.rooms.List()})
}

func (h *Handler) handleVocabRoomCreate(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	var req struct {
		UnitOrder  int    `json:"unitOrder"`
		PromptMode string `json:"promptMode"`
	}
	if r.Body != nil {
		defer r.Body.Close()
		_ = json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<14)).Decode(&req)
	}
	view, err := h.rooms.Create(user.ID, vocabDisplayName(user), req.UnitOrder, req.PromptMode)
	if err != nil {
		writeVocabRoomError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"room": view})
}

func (h *Handler) handleVocabRoomJoin(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	view, err := h.rooms.Join(r.PathValue("code"), user.ID, vocabDisplayName(user))
	if err != nil {
		writeVocabRoomError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"room": view})
}

func (h *Handler) handleVocabRoomConfig(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	defer r.Body.Close()
	var req struct {
		UnitOrder  int    `json:"unitOrder"`
		PromptMode string `json:"promptMode"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<14)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "QUIZ_INVALID_PAYLOAD", "message": "请求参数格式不正确"})
		return
	}
	view, err := h.rooms.UpdateConfig(r.PathValue("code"), user.ID, req.UnitOrder, req.PromptMode)
	if err != nil {
		writeVocabRoomError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"room": view})
}

func (h *Handler) handleVocabRoomReady(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	defer r.Body.Close()
	var req struct {
		Ready bool `json:"ready"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<14)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "QUIZ_INVALID_PAYLOAD", "message": "请求参数格式不正确"})
		return
	}
	view, err := h.rooms.SetReady(r.PathValue("code"), user.ID, req.Ready)
	if err != nil {
		writeVocabRoomError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"room": view})
}

func (h *Handler) handleVocabRoomStart(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	view, err := h.rooms.Start(r.PathValue("code"), user.ID)
	if err != nil {
		writeVocabRoomError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"room": view})
}

func (h *Handler) handleVocabRoomRematch(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	view, err := h.rooms.Rematch(r.PathValue("code"), user.ID)
	if err != nil {
		writeVocabRoomError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"room": view})
}

func (h *Handler) handleVocabRoomAction(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	defer r.Body.Close()
	var req VocabRoomActionRequest
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<14)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "QUIZ_INVALID_PAYLOAD", "message": "动作数据格式不正确"})
		return
	}
	snap, err := h.rooms.SubmitAction(r.PathValue("code"), user.ID, req)
	if err != nil {
		writeVocabRoomError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"battle": snap})
}

func (h *Handler) handleVocabRoomLeave(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	closed, err := h.rooms.Leave(r.PathValue("code"), user.ID)
	if err != nil {
		writeVocabRoomError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"closed": closed})
}

func (h *Handler) handleVocabRoomEvents(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.UserFromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "message": "请先登录账号"})
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "stream_unsupported", "message": "当前连接不支持事件流"})
		return
	}
	ch, initial, unsubscribe, err := h.rooms.Subscribe(r.PathValue("code"), user.ID)
	if err != nil {
		writeVocabRoomError(w, err)
		return
	}
	defer unsubscribe()

	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{})

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	initBytes, err := json.Marshal(initial)
	if err != nil {
		return
	}
	if _, err := fmt.Fprintf(w, "event: room_state\ndata: %s\n\n", initBytes); err != nil {
		return
	}
	flusher.Flush()

	ka := h.rooms.KeepaliveInterval
	if ka <= 0 {
		ka = vocabRoomKeepalive
	}
	ticker := time.NewTicker(ka)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case evt, open := <-ch:
			if !open {
				return
			}
			if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", evt.Event, evt.Data); err != nil {
				return
			}
			flusher.Flush()
		case <-ticker.C:
			if _, err := w.Write([]byte(": ping\n\n")); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}
