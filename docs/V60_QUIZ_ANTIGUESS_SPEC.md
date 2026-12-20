# 《IRON CLASH // 铁拳对决》v6.0 教育激励双轨融合与 7 层防乱选契约文档

> **版本**：v6.0（面向 **深圳地区五年级学生 10~11 岁** · Go `internal/quiz` ↔ 前端 `QuizDrawer` 逐字段对齐定稿）  
> **服务端口**：**`18947`**（基地址 `http://<host>:18947/api/v1`）  
> **核心目标**：结合深圳五年级核心学科（北师大版数学 / 深圳牛津沪教版英语 / 统编版语文），以 **「C · 双轨融合」** 激励模型驱动正向学习飞轮（**做题占 `75%~80%` 核心产出，机甲对局占 `20%~25%` 辅助产出**），并通过 **7 层服务端权威防乱选防试错机制 + 温暖鼓励型交互文案 + 30 题护眼软上限**，让孩子在 10~15 分钟高效专注练习中真正思考进步，用自己赢来的补给抽新机、养机甲、上停机坪热血对决。

---

## 0. 已拍板全局产品口径与目标学情锁定

| 决策项 | 最终拍板口径 | 工程与体验落地要点 |
| :--- | :--- | :--- |
| **目标用户群体** | **深圳地区五年级学生（约 10~11 岁）** | 护眼节奏优先（前 `30` 题全额 ≈ 10~15 分钟）；全程温暖鼓励语气，**严禁羞辱性/惩罚性措辞** |
| **后端服务端口** | **`18947`** | Go HTTP 服务监听 `:18947`，前端 Vite 代理与生产配置统一指向该端口 |
| **养成属性生效** | **所有对局 100% 全属性生效** | 战斗引擎直接应用等级、升星、2 槽芯片完整数值（保持攻防配平，不破 `60~90s` 与防眩晕） |
| **排行榜范围** | **所有对局统一入榜** | 当前上线 `wins`（胜场榜）/ `losses`（败场榜），底层 `(season_id, board_key)` 预留扩展 |
| **赛季与初始福利** | **30 天月度赛季** + 精简初始包 | 新号注册送 **`valkyrie`（珍珠女武神 0★ Lv.1）** + **`3` 张核心招募券** + **`1,500` 信用点** + **`60` 强化合金** |
| **激励模型** | **C · 双轨融合** | 轨 1（每题即时掉信用点+合金）+ 轨 2（每 5 题按首答正确率掉分层补给宝箱）+ 币/券换保底抽卡池 |

---

## 1. 深圳五年级示范题库结构（可热插拔 / 支持教师导入）

示范题库按深圳主流教材体系组织，并采用标准 JSON Schema，日后支持教师或家长一键导入校内正式题库：

| 学科 (`subject`) | 对齐深圳教材风格 | 核心覆盖知识点 (`knowledge_tag`) | 首选题型 (`question_type`) | 防蒙设计要点 |
| :--- | :--- | :--- | :---: | :--- |
| **数学** (`math`) | **北师大版五年级（上/下）** | 小数乘除、因数与倍数（质数/合数/最小公倍数）、分数通分与约分加减、多边形面积（平行四边形/三角形/梯形）、简易方程求解 | **`fill_number`（数字填空为主）** + 参数化动态模板题 | 服务端按 `variant_seed` 动态随机换数字，**数字填空题配合轻量数字小键盘，彻底消灭蒙 ABCD** |
| **英语** (`english`) | **深圳牛津沪教版五年级** | 高频核心词拼读与词义、情景交际对话、一般现在时/现在进行时、介词与疑问词、短句理解 | `choice`（4 选 1） | 每次发题服务端随机洗牌选项顺序，防记位置 |
| **语文** (`chinese`) | **统编版五年级** | 易错字音字形、成语与近反义词运用、课内古诗词名句理解、病句修改与修辞判断 | `choice`（4 选 1） | 每次发题服务端随机洗牌选项顺序，附简明易懂口诀解析 |

> **数字填空判分容错规范（`fill_number`）**：Go 服务端自动去除首尾空格与全角转半角，支持等价数值识别（如 `12.50` 等价于 `12.5`、带单位题干已外显 `unit_label` 如 `cm²` 免输入单位；分数题支持 `3/4` 等价或要求最简分数并在 `input_hint` 清晰提示）。

---

## 2. 双轨融合经济模型（75%~80% 做题产出 vs 20%~25% 对局产出）

### 2.1 轨 1：单题即时产出（首答 100% 基准）

| 题目难度 (`difficulty`) | 最小思考锁 (`min_think_ms`) | 基础信用点 (`credits`) | 基础强化合金 (`alloys`) | 认真首答连对加成（仅作用于信用点） |
| :--- | :---: | :---: | :---: | :--- |
| **`easy`** | `2500 ms` (`2.5s`) | `+65` | `+2` | `streak < 3`：`×1.00`<br/>`3 ≤ streak < 5`：`×1.15`<br/>`streak ≥ 5`：`×1.25`（封顶） |
| **`medium`** | `4500 ms` (`4.5s`) | `+95` | `+3` | 同上 |
| **`hard`** | `7000 ms` (`7.0s`) | `+135` | `+5` | 同上 |

### 2.2 轨 2：5 题一轮补给宝箱（严格挂钩本轮首答正确率）

> 每完成 **5 个新题首答槽位**（回炉订正题不占轮次槽位）自动在提交第 5 题的同一 Go 事务中开箱入账，零丢包：

| 本轮首答正确数 (`first_try_correct_in_round`) | 宝箱品质 (`chest_tier`) | 产出内容（前 30 题全额护眼期） | 防蹭规则 |
| :---: | :---: | :--- | :--- |
| **`5 / 5`** | **`gold`（黄金补给箱）** | **`+1` 核心招募券** + `+220` 信用点 + `+10` 合金 + **`30%`** 额外掉随机蓝/紫模组芯片 | 满星高效激励 |
| **`4 / 5`** | **`silver`（白银补给箱）** | **`+1` 核心招募券** + `+120` 信用点 + `+6` 合金 | 容错 1 题仍保整券，保护孩子信心 |
| **`3 / 5`** | **`bronze`（青铜补给箱）** | **不掉整券**；给 `+260` 信用点 + `+8` 合金 | 信用点可攒 `1,000 = 1 抽`，温和激励 |
| **`< 3 / 5`**（`0~2/5`） | **`consolation`（安慰包）** | **绝对不掉招募券、不掉信用点**；仅给 `+4` 强化合金 | 彻底断绝乱蒙蹭箱子 |

### 2.3 机甲对局辅助产出（严控占全天收益 `20%~25%`）
- 胜利局：`+80 信用点` + `+3 强化合金`；失败局：`+40 信用点` + `+2 强化合金`（每日全额前 `12` 局，第 `13+` 局降为 `20%` 产出但仍正常计入赛季胜负榜）。
- **首日 15 分钟体验闭环校验**：新号 `3` 券 + 认真做 `20` 题（约 10 分钟、4 轮均 4/5 正确）≈ 得 `4` 券 + `2,100+` 信用点（可换 `2` 券）+ 看 `4~5` 局机甲对决 ≈ **当天认真做完 20 题就能迎来首轮十连抽！**

---

## 3. 7 层防乱选防试错机制（Go 服务端权威状态机）

```mermaid
flowchart TD
    NEXT["GET /quiz/next<br/>服务端洗牌选项/生成数学新数字 · 记 issued_at_ms · 优先插队到期错题变体"] --> SUB["POST /quiz/submit<br/>计算 elapsed_ms = now - issued_at_ms"]
    SUB --> L3{"L3: elapsed_ms < min_think_ms ?"}
    L3 -->|"是 (秒点/秒填)"| TF["verdict = too_fast<br/>0连对 · 0宝箱计数 · 仅10%微鼓励币"]
    L3 -->|"否"| CHK{"校验答案是否正确"}
    CHK -->|"答对"| L2["L2: 按 attempt_no 阶梯发奖<br/>1次=100%+连对+宝箱<br/>2次=50%不计连对<br/>3+次=0% + 5~8s解析锁"]
    CHK -->|"答错"| L1["L1: 禁原地重选 · 展示解析<br/>入错题回炉队列 (间隔3~5题 · 数学换数)"]
    L1 --> L4{"L4: consecutive_wrong >= 3 ?"}
    L4 -->|"是"| CD["触发 10s 冷静充能知识卡<br/>自动降一档难度 · 清零连错"]
    TF & L2 & L1 --> L5{"L5: 盲点检测<br/>连5同位(选择题) 或 近4题贴边且正确率<35% ?"}
    L5 -->|"是"| FM["开启认真模式 focus_mode=true<br/>暂停全部奖励 · 需连续认真答对2题解除"]
    L2 --> L6["L6: 新题首答满5题结算宝箱<br/>L7: 叠加30/45题护眼软上限倍率"]
```

### 7 层规则逐层锁定表（零歧义 + 五年级温暖文案规范）

| 层级 | 机制名称 | 服务端权威判定规则 | 前端 `QuizDrawer` 温暖鼓励体验 |
| :---: | :--- | :--- | :--- |
| **L1** | **禁原地重选 + 错题回炉变体** | 1. 选择题每次由服务端 Fisher-Yates 随机洗牌 `options[]`，**绝不下发答案**；数学重难点优先走动态参数模板与 `fill_number` 数字填空；<br/>2. 答错即消费该 `instance_id`（重复提交返 `409`），严禁原地重选；<br/>3. 错题进 `retry_queue`，延迟 **`3 ~ 5`** 题回炉；数学模板题回炉必换 `variant_seed` 生成新数字 | 答错后标出思路解析并鼓励：`差一点就对啦！看看小提示，过几题再来挑战它~`，仅显示「下一题」；回炉时左上角带柔和标签 `温故小挑战` |
| **L2** | **首答全奖 vs 订正阶梯** | 按母题/知识点闭环内 `attempt_no` 分档：<br/>• `attempt_no == 1`：**`100%`** 奖励 + 连对 `+1` + 计入 5 题宝箱首答；<br/>• `attempt_no == 2`：**`50%`** 奖励，**不计连对、不计宝箱首答**；<br/>• `attempt_no >= 3`：**`0%`** 奖励，强制触发 **`explanation_lock_ms`**（`easy 5000` / `medium 6500` / `hard 8000`） | 第 2 次订正对：`订正成功，真棒！（获 50% 充能）`；第 3 次及以上：「下一题」按钮温和倒计时 `仔细读完解析再出发 (6s)...` |
| **L3** | **最小思考时间锁 (`issued_at_ms`)** | 服务端记录 `issued_at_ms`，提交时以 `elapsed_ms = server_now_ms - issued_at_ms` 判定：<br/>• `easy < 2500ms` / `medium < 4500ms` / `hard < 7000ms` → 即使蒙对也判 **`too_fast`**；<br/>• 蒙对时：**`0` 连对增量、`0` 宝箱首答计数、`0` 合金**，仅给 **`10%` 微鼓励信用点**（取整至 5）；蒙错则按错题入队列并计入盲点检测 | 选项下方极细温和思考线；触发时提示：`手速超快！多读两秒题干，机甲才能充满 100% 能量哦~` |
| **L4** | **连错 3 题冷静期 + 降档引导** | `consecutive_wrong >= 3` 时：<br/>1. 写入 `cooldown_until_ms = now + 10000`（期间 `/next` 返 `429`）；<br/>2. 下发 `cooldown_card`（贴合当前薄弱点的五年级速记口诀卡）；<br/>3. `difficulty_tier` **自动降一档**（`hard→medium`，`medium→easy`）重建信心，清零 `consecutive_wrong` | 弹出温和「机甲维护小课堂」知识卡，10s 后点「充好电啦，换道顺手题试试！」 |
| **L5** | **盲点检测「认真模式」** | 近 5 题行为窗口满足任一即置 `focus_mode = true`：<br/>1. **连 5 同位**（针对 `choice` 题）：连续 5 次提交相同 `chosen_index`；<br/>2. **速蒙低准**（覆盖 `choice` + `fill_number`）：近 4 题均满足 `elapsed_ms ≤ min_think_ms + 1200ms` 且正确率 `< 35%`（≤1/4 对）。<br/>**生效期间**：`reward_multiplier = 0` 且暂停宝箱推进；在非 `too_fast` 状态下**连续答对 2 题**（`focus_recovery_streak == 2`）立即自动解除并在第 2 题恢复全奖！ | 顶部琥珀色温和引导条：`已进入专注充能模式 · 静心连续答对 2 题就能恢复全部奖励哦 (0/2 → 1/2)`，**绝不出现“乱蒙/作弊/惩罚”字眼** |
| **L6** | **5 题宝箱首答正确率挂钩** | 仅 `attempt_no == 1` 且 `!focus_mode` 推进 `round_progress (0 → 5)`；答对且非 `too_fast` 才计入 `round_first_try_correct`；满 5 题原子开箱：`5/5 gold`、`4/5 silver`、`3/5 bronze`、`<3/5 consolation`（绝不掉券） | 顶部 5 格能量槽实时点亮（翠绿=首答对 / 浅灰=错或过快），满 5 格弹出欢快赛博开箱卡 |
| **L7** | **每日护眼健康软上限** | 按 `Asia/Shanghai` 00:00 重置当日有效题数 `daily_answered_count`（专为 10~11 岁 10~15 分钟高效练习校准）：<br/>• **`1 ~ 30` 题**：**`1.0`（100% 全额）**；<br/>• **`31 ~ 45` 题**：**`0.5`（50% 衰减；黄金/白银箱停产整券，改折算 `+350/+250` 信用点 + 50% 合金）**；<br/>• **`46+` 题**：**`0.2`（20% 微量；宝箱停产券与芯片，仅基础币/合金）** | 顶栏显示 `今日高效练习 18/30 题`；满 30 题温柔提醒：`今日 30 题高效充能已完成！太厉害啦，快去看看机甲对决并让眼睛休息一下吧~` |

---

## 4. Go `internal/quiz` ↔ 前端 `QuizDrawer` 逐字段接口契约

所有端点均需 `Authorization: Bearer <jwt>`，基地址 `http://<host>:18947/api/v1/quiz`。

### 4.1 共享 JSON / TypeScript 契约（前后端 1:1 严格一致）

```ts
export type QuizSubject = 'math' | 'english' | 'chinese';
export type QuizQuestionType = 'choice' | 'fill_number';
export type QuizDifficulty = 'easy' | 'medium' | 'hard';
export type QuizVerdict = 'correct' | 'wrong' | 'too_fast';
export type QuizChestTier = 'gold' | 'silver' | 'bronze' | 'consolation';

/** GET /api/v1/quiz/state 响应 */
export interface QuizSessionState {
  readonly daily_answered_count: number;     // 今日已答有效题数
  readonly daily_full_limit: 30;             // 五年级护眼全额上限 (1~30)
  readonly daily_half_limit: 45;             // 半额软上限 (31~45, 46+为20%)
  readonly daily_reward_multiplier: 1.0 | 0.5 | 0.2;
  readonly current_difficulty: QuizDifficulty;
  readonly streak: number;                   // 当前认真首答连对数
  readonly consecutive_wrong: number;        // 当前连错计数 (0..2)
  readonly round_progress: number;           // 本轮 5 题进度 (0..4)
  readonly round_first_try_correct: number;  // 本轮首答正确数 (0..4)
  readonly round_slots: readonly ('pending' | 'correct' | 'wrong' | 'too_fast')[]; // 长度固定 5
  readonly focus_mode: boolean;              // L5 是否处于专注充能模式
  readonly focus_recovery_streak: number;    // 解除进度 (0..2)
  readonly cooldown_until_ms: number;        // L4 冷静期截止毫秒时间戳 (0 = 无)
  readonly pending_retry_count: number;      // L1 待回炉错题数
}

/** GET /api/v1/quiz/next?subject=math|english|chinese|all 响应 */
export interface QuizQuestionPayload {
  readonly instance_id: string;              // 一次性题例 UUID（防重放与原地重选）
  readonly question_key: string;             // 母题/动态模板 ID（供回炉追踪）
  readonly subject: QuizSubject;             // 'math' | 'english' | 'chinese'
  readonly curriculum_tag: string;           // 教材标，如 '北师大五年级数学' / '深圳牛津五年级英语' / '统编五年级语文'
  readonly knowledge_tag: string;            // 知识点，如 '小数除法' / '三角形面积' / '简易方程'
  readonly question_type: QuizQuestionType;  // 'choice' | 'fill_number'
  readonly difficulty: QuizDifficulty;
  readonly stem: string;                     // 题干（动态数学模板题已实例化具体数字）
  readonly options: readonly string[];       // choice 题为洗牌后的 4 个选项；fill_number 题为空数组 []
  readonly input_hint: string | null;        // fill_number 填答提示，如 '输入整数或小数，如 12.5' / '最简分数，如 3/4'
  readonly unit_label: string | null;        // fill_number 外显单位，如 'cm²' / '元'，无则 null
  readonly issued_at_ms: number;             // 服务端发题毫秒时间戳 (L3 权威基准)
  readonly min_think_ms: number;             // 2500 / 4500 / 7000
  readonly is_retry: boolean;                // 是否为 L1 错题回炉变体
  readonly attempt_no: number;               // L2 第几次尝试 (1=首答, 2=首次订正, >=3=深度订正)
  readonly session: QuizSessionState;
}

/** POST /api/v1/quiz/submit 请求 */
export interface QuizSubmitRequest {
  readonly instance_id: string;
  readonly chosen_index?: number;            // question_type === 'choice' 时必填 (0..3)
  readonly answer_text?: string;             // question_type === 'fill_number' 时必填（如 "12.5"、"3/4"）
}

/** POST /api/v1/quiz/submit 响应 */
export interface QuizSubmitResponse {
  readonly instance_id: string;
  readonly verdict: QuizVerdict;             // 'correct' | 'wrong' | 'too_fast'
  readonly is_answer_correct: boolean;       // 客观上是否答对（too_fast 时可能为 true）
  readonly correct_index: number | null;     // choice 题提交后揭晓 (0..3)；fill_number 为 null
  readonly correct_answer_display: string;   // 标准答案展示文案（如 "12.5 cm²" 或选项全文）
  readonly explanation: string;              // 五年级易懂口诀/步骤解析
  readonly elapsed_ms: number;               // 服务端实测思考耗时
  readonly attempt_no: number;               // 本题第几次尝试
  readonly attempt_reward_ratio: 1.0 | 0.5 | 0.1 | 0.0;
  readonly explanation_lock_ms: number;      // L2 第3+次强制阅读解析锁 (0 或 5000/6500/8000)
  readonly reward: {
    readonly credits: number;
    readonly alloys: number;
    readonly tickets: number;                // 单题恒为 0，整券仅随宝箱产出
  };
  readonly chest_reward: null | {            // L6 满 5 题原子开箱返回，否则 null
    readonly tier: QuizChestTier;
    readonly first_try_correct: number;      // 0..5
    readonly credits: number;
    readonly alloys: number;
    readonly tickets: number;                // 前 30 题内 gold/silver=1，bronze/consolation=0
    readonly bonus_chip_id: string | null;   // gold 30% 掉落模组芯片 ID
  };
  readonly cooldown_card: null | {           // L4 连错 3 题触发，否则 null
    readonly knowledge_tag: string;
    readonly tip_title: string;
    readonly tip_body: string;
    readonly downgraded_to: QuizDifficulty;
    readonly lock_ms: 10000;
  };
  readonly notice_message: string | null;    // 温暖鼓励型前端提示文案
  readonly session: QuizSessionState;
  readonly wallet: {
    readonly credits: number;
    readonly tickets: number;
    readonly alloys: number;
  };
}
```

### 4.2 服务端防绕过错误码约定
- `409 QUIZ_INSTANCE_CONSUMED`：同一 `instance_id` 重复提交（彻底封死 L1 原地重选与抓包重放）。
- `429 QUIZ_COOLDOWN_ACTIVE`：L4 10 秒冷静期内提前请求 `/next`，附带 `retry_after_ms`。
- `400 QUIZ_INVALID_PAYLOAD`：选择题 `chosen_index` 非 `0..3`，或填空题 `answer_text` 为空/超长（`> 32` 字符）。

---

## 5. QA 必测 7 条防乱选与五年级适配验收断言

| 序号 | 验收场景 | 必过断言标准 (Pass) |
| :---: | :--- | :--- |
| **Q1** | **L1 禁原地重选 + 数学换数填空** | 错题重提同 `instance_id` 必返 `409`；延迟 `3~5` 题回炉；北师大数学模板题回炉 `stem` 数字改变，且 `fill_number` 支持 `"12.50" == "12.5"` 容错判分 |
| **Q2** | **L2 订正阶梯** | `attempt_no=1` 对给 `100%` 且 `streak+1`、`round_progress+1`；`attempt_no=2` 给 `50%` 不计连对与宝箱；`attempt_no≥3` 奖励为 `0` 且 `explanation_lock_ms ∈ [5000, 8000]` |
| **Q3** | **L3 最小思考锁** | 发题 `1000ms` 内交正确答案，服务端必返 `verdict="too_fast"`、`streak` 不增、`round_first_try_correct` 不增、合金为 `0` |
| **Q4** | **L4 连错 3 题冷静期** | 连错 3 题必返 `cooldown_card`（`lock_ms=10000`）、难度降档、10s 内调 `/next` 返回 `429` |
| **Q5** | **L5 专注充能模式** | 连续 5 次提交 `chosen_index=0`（或近 4 题贴边 `min_think_ms+1200ms` 且正确率 `<35%`）必置 `focus_mode=true` 且发奖 `0`；连续认真答对 2 题自动解除并恢复发奖 |
| **Q6** | **L6 宝箱挂钩首答率** | 前 30 题内：`5/5 → gold (tickets=1)`、`4/5 → silver (tickets=1)`、`3/5 → bronze (tickets=0)`、`2/5 → consolation (tickets=0, credits=0, alloys=4)` |
| **Q7** | **L7 五年级护眼 30/45 上限** | 第 `31` 题自动切 `0.5` 倍且宝箱停产整券；第 `46` 题自动切 `0.2` 倍并弹护眼提醒；结合每日 10~12 局对决，做题收益稳定占总产出 `75%~80%` |
