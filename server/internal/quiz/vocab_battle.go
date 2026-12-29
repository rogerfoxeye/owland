package quiz

import (
	"context"
	"database/sql"
	"fmt"
	"sort"

	"owland/server/internal/catalog"
)

// VocabBattleDeck 对应 GET /api/vocab/battle-deck 响应，供《单词侏罗纪》本地零延迟对战使用。
type VocabBattleDeck struct {
	UnitOrder      int                 `json:"unitOrder"`
	UnitLabel      string              `json:"unitLabel"`
	TotalWords     int                 `json:"totalWords"`
	LearnedWords   int                 `json:"learnedWords"`
	MasteredWords  int                 `json:"masteredWords"`
	DueReviewCount int                 `json:"dueReviewCount"`
	Units          []VocabUnitProgress `json:"units"`
	Words          []VocabWordItem     `json:"words"`
	Distractors    []VocabWordItem     `json:"distractors"`
}

// VocabBattleWordOutcome 表示单场对战中某个单词的作答记录。
type VocabBattleWordOutcome struct {
	WordID    string `json:"wordId"`
	Correct   bool   `json:"correct"`
	ElapsedMs int64  `json:"elapsedMs,omitempty"`
}

// VocabBattleResultRequest 对应 POST /api/vocab/battle-result 请求体。
type VocabBattleResultRequest struct {
	UnitOrder int                      `json:"unitOrder"`
	Mode      string                   `json:"mode"` // "solo" | "duo"
	SyncSRS   bool                     `json:"syncSrs"`
	Outcomes  []VocabBattleWordOutcome `json:"outcomes"`
}

// VocabBattleResultResponse 对应 POST /api/vocab/battle-result 响应体。
type VocabBattleResultResponse struct {
	SyncedWords    int                 `json:"syncedWords"`
	TotalWords     int                 `json:"totalWords"`
	LearnedWords   int                 `json:"learnedWords"`
	MasteredWords  int                 `json:"masteredWords"`
	DueReviewCount int                 `json:"dueReviewCount"`
	Units          []VocabUnitProgress `json:"units"`
}

const (
	vocabBattleDefaultDeckSize = 80
	vocabBattleMinDeckSize     = 12
	vocabBattleMaxDeckSize     = 200
	vocabBattleMaxOutcomes     = 300
)

// GetVocabBattleDeck 按艾宾浩斯优先级（到期复习 > 薄弱词 > 新词 > 提前复习）一次性构建对战词包与干扰词池。
func (s *Service) GetVocabBattleDeck(ctx context.Context, userID int64, unitOrder, count int) (*VocabBattleDeck, error) {
	snap := s.catalog.Snapshot()
	nowMs := s.Now().UnixMilli()

	if count <= 0 {
		count = vocabBattleDefaultDeckSize
	}
	if count < vocabBattleMinDeckSize {
		count = vocabBattleMinDeckSize
	}
	if count > vocabBattleMaxDeckSize {
		count = vocabBattleMaxDeckSize
	}

	overview, err := s.GetVocabOverview(ctx, userID, 0)
	if err != nil {
		return nil, err
	}

	out := &VocabBattleDeck{
		UnitOrder:      unitOrder,
		UnitLabel:      "全部 1000 词",
		TotalWords:     overview.TotalWords,
		LearnedWords:   overview.LearnedWords,
		MasteredWords:  overview.MasteredWords,
		DueReviewCount: overview.DueReviewCount,
		Units:          overview.Units,
		Words:          []VocabWordItem{},
		Distractors:    []VocabWordItem{},
	}
	if snap.Vocab == nil || len(snap.Vocab.Words) == 0 {
		return out, nil
	}

	var pool []catalog.VocabWord
	if unitOrder > 0 {
		foundUnit := false
		for _, u := range snap.Vocab.Units {
			if u.Order == unitOrder {
				foundUnit = true
				out.UnitLabel = u.Label
				break
			}
		}
		if !foundUnit {
			return nil, fmt.Errorf("%w: 不存在的词汇关卡 unit=%d", ErrInvalidPayload, unitOrder)
		}
		pool = snap.VocabByUnit[unitOrder]
		if len(pool) < 4 {
			pool = snap.Vocab.Words
		}
	} else {
		pool = snap.Vocab.Words
	}

	type wordStat struct {
		seen         int
		correct      int
		mastery      int
		lastAt       int64
		nextReviewAt int64
		intervalDays int
	}
	stats := make(map[string]wordStat)
	rows, err := s.sqlDB.QueryContext(ctx, `
		SELECT word_id, times_seen, times_correct, mastery_level, last_seen_at, next_review_at, sr_interval_days
		FROM vocab_word_state WHERE user_id = ?
	`, userID)
	if err != nil {
		return nil, fmt.Errorf("query vocab_word_state for battle deck: %w", err)
	}
	for rows.Next() {
		var wid string
		var st wordStat
		if err := rows.Scan(&wid, &st.seen, &st.correct, &st.mastery, &st.lastAt, &st.nextReviewAt, &st.intervalDays); err != nil {
			rows.Close()
			return nil, err
		}
		stats[wid] = st
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	toItem := func(w catalog.VocabWord) VocabWordItem {
		st := stats[w.ID]
		return VocabWordItem{
			ID:             w.ID,
			Word:           w.Word,
			Phonetic:       w.Phonetic,
			POS:            w.POS,
			Zh:             w.Zh,
			UnitID:         w.UnitID,
			UnitOrder:      w.UnitOrder,
			Example:        w.Example,
			ExampleZh:      w.ExampleZh,
			TimesSeen:      st.seen,
			TimesCorrect:   st.correct,
			MasteryLevel:   st.mastery,
			SRIntervalDays: st.intervalDays,
			NextReviewAt:   st.nextReviewAt,
			Mastered:       st.mastery >= 2,
		}
	}

	var due, weak, unseen, review []catalog.VocabWord
	for _, w := range pool {
		st := stats[w.ID]
		switch {
		case st.mastery > 0 && st.nextReviewAt > 0 && st.nextReviewAt <= nowMs:
			due = append(due, w)
		case st.seen > 0 && st.mastery == 0:
			weak = append(weak, w)
		case st.seen == 0:
			unseen = append(unseen, w)
		default:
			review = append(review, w)
		}
	}

	sort.Slice(due, func(i, j int) bool {
		return stats[due[i].ID].nextReviewAt < stats[due[j].ID].nextReviewAt
	})
	sort.Slice(weak, func(i, j int) bool {
		si, sj := stats[weak[i].ID], stats[weak[j].ID]
		if si.correct != sj.correct {
			return si.correct < sj.correct
		}
		return si.lastAt < sj.lastAt
	})
	shuffleVocabSlice(unseen)
	sort.Slice(review, func(i, j int) bool {
		return stats[review[i].ID].nextReviewAt < stats[review[j].ID].nextReviewAt
	})

	ordered := make([]catalog.VocabWord, 0, len(pool))
	ordered = append(ordered, due...)
	ordered = append(ordered, weak...)
	ordered = append(ordered, unseen...)
	ordered = append(ordered, review...)

	limit := count
	if limit > len(ordered) {
		limit = len(ordered)
	}
	selectedIDs := make(map[string]bool, limit)
	out.Words = make([]VocabWordItem, 0, limit)
	for i := 0; i < limit; i++ {
		w := ordered[i]
		selectedIDs[w.ID] = true
		out.Words = append(out.Words, toItem(w))
	}

	// 额外补充干扰词池（优先同单元剩余词，不足再从全库补齐），确保 4 选 1 始终有充足且去重的干扰项
	distractorPool := make([]catalog.VocabWord, 0, 64)
	for i := limit; i < len(ordered); i++ {
		w := ordered[i]
		if !selectedIDs[w.ID] {
			selectedIDs[w.ID] = true
			distractorPool = append(distractorPool, w)
		}
	}
	if len(distractorPool) < 32 {
		extra := make([]catalog.VocabWord, 0, len(snap.Vocab.Words))
		for _, w := range snap.Vocab.Words {
			if !selectedIDs[w.ID] {
				extra = append(extra, w)
			}
		}
		shuffleVocabSlice(extra)
		need := 48 - len(distractorPool)
		if need > len(extra) {
			need = len(extra)
		}
		distractorPool = append(distractorPool, extra[:need]...)
	}
	if len(distractorPool) > 80 {
		distractorPool = distractorPool[:80]
	}
	out.Distractors = make([]VocabWordItem, 0, len(distractorPool))
	for _, w := range distractorPool {
		out.Distractors = append(out.Distractors, toItem(w))
	}

	return out, nil
}

func shuffleVocabSlice(xs []catalog.VocabWord) {
	for i := len(xs) - 1; i > 0; i-- {
		j, err := cryptoRandIntN(i + 1)
		if err != nil {
			continue
		}
		xs[i], xs[j] = xs[j], xs[i]
	}
}

// SubmitVocabBattleResult 批量回写《单词侏罗纪》单场对局的艾宾浩斯记忆进度。
// 为防止单局重复作答同一词刷高 mastery_level，每个单词在一场对局中最多计入一次状态转移；
// 若本局内该词曾答错，则按 "wrong" 回写以确保进入复习队列。
func (s *Service) SubmitVocabBattleResult(ctx context.Context, userID int64, req VocabBattleResultRequest) (*VocabBattleResultResponse, error) {
	if len(req.Outcomes) > vocabBattleMaxOutcomes {
		return nil, fmt.Errorf("%w: 单次最多同步 %d 条词汇记录", ErrInvalidPayload, vocabBattleMaxOutcomes)
	}

	snap := s.catalog.Snapshot()
	validWordIDs := make(map[string]bool)
	if snap.Vocab != nil {
		for _, w := range snap.Vocab.Words {
			validWordIDs[w.ID] = true
		}
	}

	type aggregated struct {
		wordID   string
		hasWrong bool
	}
	order := make([]string, 0, len(req.Outcomes))
	aggMap := make(map[string]*aggregated, len(req.Outcomes))
	for _, item := range req.Outcomes {
		if !validWordIDs[item.WordID] {
			continue
		}
		cur, exists := aggMap[item.WordID]
		if !exists {
			cur = &aggregated{wordID: item.WordID}
			aggMap[item.WordID] = cur
			order = append(order, item.WordID)
		}
		if !item.Correct {
			cur.hasWrong = true
		}
	}

	synced := 0
	if req.SyncSRS && len(order) > 0 {
		nowMs := s.Now().UnixMilli()
		if err := withImmediateTx(ctx, s.sqlDB, func(conn *sql.Conn) error {
			for _, wid := range order {
				verdict := "correct"
				if aggMap[wid].hasWrong {
					verdict = "wrong"
				}
				if err := updateVocabEbbinghausState(ctx, conn, userID, wid, verdict, 1, nowMs); err != nil {
					return err
				}
				synced++
			}
			return nil
		}); err != nil {
			return nil, fmt.Errorf("sync vocab battle result: %w", err)
		}
	}

	overview, err := s.GetVocabOverview(ctx, userID, 0)
	if err != nil {
		return nil, err
	}
	return &VocabBattleResultResponse{
		SyncedWords:    synced,
		TotalWords:     overview.TotalWords,
		LearnedWords:   overview.LearnedWords,
		MasteredWords:  overview.MasteredWords,
		DueReviewCount: overview.DueReviewCount,
		Units:          overview.Units,
	}, nil
}
