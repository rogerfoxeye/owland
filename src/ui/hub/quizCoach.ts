/**
 * IRON CLASH // 小羽领航员答题教练 (`src/ui/hub/quizCoach.ts`)
 *
 * 面向深圳五年级（10–11 岁）语数英玩家的零外链双人格语音、Web Audio 微音效与内联 SVG 吉祥物模块：
 * - 零外部音频 / 零图片 / 零 CDN / 零 XSS（全部路径与文案为纯静态常量）
 * - 默认 `'rival'` 嘴硬宿敌（超短犀利吐槽、前后连贯接话）+ 可切换 `'warm'` 暖心领航员
 * - 本地预合成神经中文语音 MP3（`./audio/voice/manifest.json`，100% 离线零外链 CDN）
 * - Web Audio 程序化柔和音效（严格限幅 gain <= 0.22，零刺耳锯齿爆音）
 * - 小羽领航员 (`viewBox="0 0 64 64"`) 赛博猫头鹰飞行员内联 SVG 与双人格情绪动效
 */

import { getCachedVoiceManifest, loadVoiceManifest, unlockHtmlAudioElement } from '../../audio/voiceManifest';

export type CoachPersona = 'rival' | 'warm';

export type CoachMood =
  | 'idle'
  | 'thinking'
  | 'happy'
  | 'cheer'
  | 'encourage'
  | 'rest'
  | 'chest';

export type CoachLineEvent =
  | 'welcome'
  | 'correct'
  | 'streak2'
  | 'streak3'
  | 'streak4'
  | 'streak5'
  | 'retry_correct'
  | 'wrong'
  | 'too_fast'
  | 'chest_drop_gold'
  | 'chest_drop_silver'
  | 'chest_drop_bronze'
  | 'chest_drop_consolation'
  | 'chest_open_ticket'
  | 'chest_open_chip'
  | 'chest_open_normal'
  | 'cooldown'
  | 'focus_enter'
  | 'focus_recover'
  | 'daily_cap';

export interface QuizDialogueContext {
  readonly event: CoachLineEvent;
  readonly verdict?: 'correct' | 'wrong' | 'too_fast';
  readonly youScore: number;
  readonly rivalScore: number;
  readonly roundProgress: number;
  readonly roundSize: number;
  readonly streak: number;
  readonly consecutiveWrong: number;
  readonly isRetry?: boolean;
  readonly prevRoundTier?: string | null;
  readonly resetRound?: boolean;
}

const VOICE_STORAGE_KEY = 'owland_quiz_voice_on';
const PERSONA_STORAGE_KEY = 'owland_quiz_persona';
const STYLE_ELEMENT_ID = 'owland-quiz-coach-style';
const MASTER_GAIN_CAP = 0.22;

const ALL_MOODS: readonly CoachMood[] = [
  'idle',
  'thinking',
  'happy',
  'cheer',
  'encourage',
  'rest',
  'chest',
];

const ALL_PERSONAS: readonly CoachPersona[] = ['rival', 'warm'];

/** 暖心领航员台词池（完整保留原有 82 条） */
const COACH_LINES_WARM: Readonly<Record<CoachLineEvent, readonly string[]>> = {
  welcome: [
    '小羽领航员报到！答满五题就能召唤空投宝箱，准备起飞咯！',
    '嗨，王牌小机师！语数英热身开始，一起去摘黄金宝箱吧！',
    '机库能量已就绪，慢慢读题、稳稳出手，宝箱就在前方等你！',
    '欢迎回来！今天也挑几道拿手好题，给机甲充点满满能量吧！',
  ],
  correct: [
    '答对啦！思路真清晰，小羽给你比个大大的赞！',
    '漂亮一击！第一格连击能量点亮，继续稳住节奏！',
    '哇，一击命中！你刚才读题可认真了！',
    '真棒！知识引擎嗡嗡响，这波开局超级稳！',
    '漂亮一击！这道题被你轻松拿下啦！',
  ],
  streak2: [
    '连对两题啦！手感热起来了，能量条呼呼往上涨！',
    '二连击达成！你这状态就像开了轻盈助推器！',
    '又对了！两颗小星星点亮，稳扎稳打超厉害！',
    '太丝滑了！连对两题，保持这个好节奏冲向宝箱！',
  ],
  streak3: [
    '三连对！已经稳过半程啦，白银宝箱在向你招手！',
    '漂亮的三连击！语数英小达人果然名不虚传！',
    '连对三题咯！小羽的雷达都在为你闪闪发光！',
    '稳稳拿下三题！再加把劲，金色光芒就在前面等你！',
  ],
  streak4: [
    '再答对一题就是黄金宝箱啦！',
    '四连击啦！深呼吸读清题，下一题就能召唤黄金空投！',
    '只差最后一步！稳住拿下第五题，黄金宝箱等你开！',
    '哇塞四连对！小羽已经准备好接住天上的黄金宝箱了！',
  ],
  streak5: [
    '五题全对！黄金宝箱从天而降！',
    '满分五连击！黄金空投已经锁定位点，快来拆惊喜吧！',
    '太牛啦！五题全部命中，黄金宝箱闪亮登场！',
    '王牌机师诞生！五连对通关，快点开属于你的黄金宝箱！',
  ],
  retry_correct: [
    '订正成功，你彻底学会啦！',
    '哇，转个弯就想明白了！这份坚持比满分还闪亮！',
    '复仇成功！刚刚的小难点已经变成你的得分强项啦！',
    '干得漂亮！自己改对的题记得最牢，小羽超佩服你！',
  ],
  wrong: [
    '没关系，看看小提示，一会儿再来拿下它！',
    '差一点点就碰到正确答案啦，读读提示再试思路超棒的！',
    '别着急，发现一个小盲区其实是赚到了，咱们慢慢拆解它！',
    '小羽陪你一起看提示，摸清小陷阱下次就稳赢啦！',
    '每道错题都是升级芯片，先记住小窍门，下一题继续加油！',
  ],
  too_fast: [
    '哎呀飞太快啦！让眼睛停两秒，看清每一个关键词哦！',
    '小火箭先踩踩刹车～慢慢读完选项，准确率会飙升呢！',
    '哇手速真快！不过咱们不拼速度，稳稳看清题目更厉害！',
    '慢一点点就好，小羽等你把题干读完再起飞！',
  ],
  chest_drop_gold: [
    '哇——黄金空投宝箱咚地落地啦！快戳它摇一摇开奖！',
    '闪闪发光的黄金宝箱送达！今天的表现值得大大庆祝！',
    '黄金补给从天而降！里面说不定藏着超级稀有的惊喜哦！',
    '金色空投箱稳稳着陆！快把这份王牌战利品拆开看看！',
  ],
  chest_drop_silver: [
    '白银空投宝箱抵达机库！表现超棒，快来开箱吧！',
    '亮晶晶的白银宝箱送给你，点击摇开看看有什么好东西！',
    '银色补给箱稳稳落地！好成绩配上好奖励，真棒！',
    '哇，拿到白银宝箱啦！再多练几题下次冲黄金！',
  ],
  chest_drop_bronze: [
    '青铜空投宝箱到货啦！坚持答完就是大大的胜利！',
    '暖暖的青铜宝箱送给你，快拆开收下机甲强化补给吧！',
    '每一份认真都有回响，青铜宝箱已就位，点开领取咯！',
    '顺利抵达宝箱站！打开青铜补给，积累能量越来越强！',
  ],
  chest_drop_consolation: [
    '鼓励合金补给包送达！认真挑战完五题本身就超了不起！',
    '小羽给你备好了暖心鼓励包，先收下补给，待会儿再战更顺手！',
    '不气馁最酷啦！收下合金补给包，错过的知识点都变成经验啦！',
    '暖心空投落地！每次尝试都在变强，拆开看看小礼物吧！',
  ],
  chest_open_ticket: [
    '欧气爆发！开出抽卡券啦，快去机库试试好运气吧！',
    '哇塞，居然藏着一张闪亮抽卡券！今天手气也太棒了吧！',
    '大奖命中！抽卡券飞进背包啦，小羽为你欢呼！',
    '叮咚！稀有抽卡券到手，王牌补给直接拉满！',
  ],
  chest_open_chip: [
    '太惊喜啦！开出机甲强化芯片，快去给爱机装上吧！',
    '哇！闪烁的强化芯片到手了，你的机甲又变强一大截！',
    '高能芯片现身！这是认真答题最酷的勋章！',
    '好运连连！收获珍贵强化芯片，机库战力要起飞咯！',
  ],
  chest_open_normal: [
    '满满一袋实用补给入账！积少成多，升级机甲超管用！',
    '收获满满！信用点和强化合金都装进背包，离强化又近一步啦！',
    '漂亮开箱！每一颗资源都在让你的机甲更闪耀！',
    '补给全部签收成功！准备好了随时再来一轮吧！',
  ],
  cooldown: [
    '先活动一下肩膀、喝口温水，休息一会儿眼睛更明亮哦！',
    '刚冲刺完好棒呀，顺便让大脑把刚才的小技巧存进记忆库吧！',
    '小羽陪你深呼吸三次，放松一下马上又能元气满满出发！',
    '稍微歇一口气，看看远处的绿树，下一轮状态会更好！',
  ],
  focus_enter: [
    '小羽悄悄提醒：咱们先把注意力收回来，认真看清眼前这一题吧！',
    '切换专注领航模式咯！放轻松，跟着小羽把这题稳稳读完！',
    '刚刚好像分神了一下下，没关系，咱们深呼吸重新锁定目标！',
    '启动安静雷达～排除干扰，只看题干和选项，你一定行！',
  ],
  focus_recover: [
    '专注力满血回归！小羽给你点亮一盏绿灯，继续冲呀！',
    '太棒啦！一下子就把注意力拉回来了，自控力超强！',
    '雷达重新锁定成功！保持这份清爽状态，好题统统拿下！',
    '哇，调整得真快！元气满满继续领航吧！',
  ],
  daily_cap: [
    '今天的答题任务大丰收啦！快去伸伸懒腰、护护眼，明天再见咯！',
    '今天的知识燃料已经装满啦！剩下的时间好好玩耍或休息吧！',
    '打卡满额达成，超级自律！小羽在这里等你明天继续冒险！',
    '今日领航圆满完成！你真厉害，给努力的自己一个大拥抱吧！',
  ],
};

/** 嘴硬宿敌台词池（超短犀利嘲讽风，五年级秒懂、零说教/零废话/零脏话/零篮球词） */
const COACH_LINES_RIVAL: Readonly<Record<CoachLineEvent, readonly string[]>> = {
  welcome: [
    '别睡了，开整！',
    '五题一局，接招！',
    '今天还想输？',
    '来送分的？',
    '又来挑战啦？',
  ],
  correct: [
    '蒙的吧？',
    '肯定手滑点对了！',
    '算你撞大运！',
    '这也能让你蒙中？',
    '下题你必错！',
    '才对一题急啥？',
  ],
  streak2: [
    '两题就飘了？',
    '马上打回原形！',
    '别笑，下题翻车！',
    '蒙两次还挺骄傲？',
  ],
  streak3: [
    '偷看答案了吧？',
    '三连蒙？我不信！',
    '运气快用光了吧！',
    '别得意，还差两题！',
  ],
  streak4: [
    '金箱？想得美！',
    '最后这题必卡你！',
    '四题而已，慌啥！',
    '停！别真全对了！',
  ],
  streak5: [
    '开挂了吧你？',
    '算你狠，不服！',
    '这局我让着你的！',
    '下局你别想赢！',
  ],
  retry_correct: [
    '看两遍才蒙对？',
    '还好不算9漏鱼！',
    '算你捡回这一分！',
    '总算改对了！',
  ],
  wrong: [
    '你还不如去睡觉！',
    '你是9漏鱼吧！',
    '你只会干饭吗？',
    '就这？',
    '你睡着了吗？',
    '乱选都比你对！',
    '用脚选的吧？',
    '闭眼都能赢你！',
    '眼神忘带啦？',
    '这题放水都漏了！',
    '我奶奶都比你快！',
    '你这叫认真？',
  ],
  too_fast: [
    '瞎点啥呢？',
    '用脚按的？',
    '急着去吃饭？',
    '闭眼乱蒙呢？',
    '漏看关键词啦！',
    '抢这么快干嘛？',
  ],
  chest_drop_gold: [
    '切，不就个金箱！',
    '拿去吧，让你的！',
    '运气爆棚而已！',
    '下局给你赢回来！',
  ],
  chest_drop_silver: [
    '就差一题，笑死！',
    '银箱也敢炫耀？',
    '金箱飞走咯！',
    '下局再抢金箱！',
  ],
  chest_drop_bronze: [
    '小铜箱也开心？',
    '才及格，就这？',
    '寒酸得我都笑了！',
    '闭眼都能拿这箱！',
  ],
  chest_drop_consolation: [
    '就这？去吃饭吧！',
    '还以为你挺强呢！',
    '输成这样，服不？',
    '去睡一觉再来？',
    '赢你真没意思！',
  ],
  chest_open_ticket: [
    '啧，全靠运气！',
    '欧皇附体了？',
    '切，酸死了！',
    '券再多也白搭！',
  ],
  chest_open_chip: [
    '装再强还是输！',
    '白瞎这好芯片！',
    '哟，偷笑呢？',
    '有装备照样赢你！',
  ],
  chest_open_normal: [
    '就这点东西？',
    '笑死，啥也没有！',
    '非酋实锤咯！',
    '这箱子真寒酸！',
  ],
  cooldown: [
    '歇会吧，别硬撑！',
    '喘口气，免得哭！',
    '十秒够你清醒没？',
    '去洗把脸再来！',
  ],
  focus_enter: [
    '你睡着了吗？',
    '眼神飘哪了？',
    '发啥呆呢？',
    '看题呀，大哥！',
  ],
  focus_recover: [
    '哟，终于醒了？',
    '睡够了没？',
    '还以为掉线了！',
    '总算肯睁眼啦？',
  ],
  daily_cap: [
    '终于做完？歇吧！',
    '明天继续赢你！',
    '别熬夜，快睡！',
    '明天见，别躲！',
  ],
};

/** 嘴硬宿敌「认输服气池」（学生答对时 50% 概率触发，与嘴硬嘴炮池 50/50 切换） */
const RIVAL_CONCEDE_SINGLE_LINES: readonly string[] = [
  '服了服了，你真会！',
  '我认栽，接不住了！',
  '算你厉害，我投降！',
];

const RIVAL_CONCEDE_STREAK_LINES: readonly string[] = [
  '服了服了，你真会！',
  '我认栽，接不住了！',
  '举白旗，别再连了！',
  '算你厉害，我投降！',
];

const RIVAL_CONCEDE_VICTORY_LINES: readonly string[] = [
  '主机宕机，彻底输了！',
  '机甲认栽，你是老大！',
  '完败！给你让出王座！',
  '全服认证，你赢麻了！',
];

/** 金箱掉落「心痛抢箱 / 破防喊冤」池 */
const RIVAL_GOLD_DROP_ROBBED_LINES: readonly string[] = [
  '你抢走了我的宝箱！',
  '喂！那是我藏的金箱！',
  '完蛋，私房金箱没了！',
  '我攒好久的金箱啊！',
  '救命，家底都被你端了！',
  '警报！金库被你轰开了！',
];

/** 金箱掉落「滑跪上贡 / 机甲认栽」池 */
const RIVAL_GOLD_DROP_TRIBUTE_LINES: readonly string[] = [
  '大人，收下小人的箱子！',
  '大王饶命，金箱双手奉上！',
  '老大请笑纳，小的服了！',
  '给大佬递箱，下局轻点虐！',
  '小的投降，金箱归您管！',
  '系统死机，自动交出金箱！',
  '机甲认栽，金箱密码给你！',
];

/** 金箱开出抽卡券时的破防/服软池 */
const RIVAL_CHEST_OPEN_TICKET_CONCEDE_LINES: readonly string[] = [
  '连抽卡券都被你顺走了！',
  '给小人留张券吧，求你了！',
  '大人手气太顶，彻底认栽！',
  '金箱加好货，大佬带带我！',
];

/** 金箱开出额外芯片时的破防/服软池 */
const RIVAL_CHEST_OPEN_CHIP_CONCEDE_LINES: readonly string[] = [
  '完了，这芯片我也想要啊！',
  '大人手气太顶，彻底认栽！',
  '金箱加好货，大佬带带我！',
  '给大佬递芯片，下局轻点打！',
];

export type GoldChestRivalTone = 'robbed' | 'tribute' | 'taunt';

const COACH_LINE_POOLS: Readonly<
  Record<CoachPersona, Readonly<Record<CoachLineEvent, readonly string[]>>>
> = {
  rival: COACH_LINES_RIVAL,
  warm: COACH_LINES_WARM,
};

/** 优先匹配温暖亲切的中文女声（兼容 Windows / macOS / iOS / Android / Chrome / Edge） */
const PREFERRED_FEMALE_ZH_PATTERNS: readonly RegExp[] = [
  /xiaoxiao/i,
  /xiaoyi/i,
  /xiaohan/i,
  /xiaomeng/i,
  /xiaomo/i,
  /xiaorui/i,
  /xiaoxuan/i,
  /huihui/i,
  /yaoyao/i,
  /ting[- ]?ting/i,
  /mei[- ]?jia/i,
  /yu[- ]?shu/i,
  /ya[- ]?ting/i,
  /shan[- ]?shan/i,
  /sin[- ]?ji/i,
  /lili/i,
  /google\s*普通话/i,
  /female|女声|女/i,
];

const LIKELY_MALE_ZH_PATTERNS: readonly RegExp[] = [
  /kangkang/i,
  /yunxi/i,
  /yunyang/i,
  /yunjian/i,
  /yunhao/i,
  /zhiwei/i,
  /male|男声|男/i,
];

/** 固定常量 SVG：小羽领航员（赛博猫头鹰飞行员，64x64，无外部资源/无动态插值） */
const MASCOT_SVG_MARKUP = `<svg class="coach-svg" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <circle class="coach-halo" cx="32" cy="34" r="26" fill="rgba(56,189,248,0.12)" stroke="rgba(56,189,248,0.28)" stroke-width="1"/>
  <g class="coach-fx coach-fx-think">
    <circle class="coach-think-d1" cx="49" cy="14" r="1.9" fill="#38bdf8"/>
    <circle class="coach-think-d2" cx="53.5" cy="9.5" r="2.4" fill="#fbbf24"/>
    <circle class="coach-think-d3" cx="44" cy="9" r="1.3" fill="#e2e8f0"/>
  </g>
  <g class="coach-fx coach-fx-cheer">
    <polygon class="coach-spark coach-spark-1" points="11,9 12.6,12.8 16.5,14.2 12.6,15.6 11,19.4 9.4,15.6 5.5,14.2 9.4,12.8" fill="#fbbf24"/>
    <polygon class="coach-spark coach-spark-2" points="53,10 54.4,13.1 57.6,14.3 54.4,15.5 53,18.6 51.6,15.5 48.4,14.3 51.6,13.1" fill="#38bdf8"/>
    <polygon class="coach-spark coach-spark-3" points="32,2.5 33.1,5.2 35.8,6.2 33.1,7.2 32,9.9 30.9,7.2 28.2,6.2 30.9,5.2" fill="#fde68a"/>
  </g>
  <g class="coach-fx coach-fx-rest">
    <path class="coach-zzz coach-zzz-1" d="M46 13h4.6l-4.4 4.8h4.6" stroke="#93c5fd" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    <path class="coach-zzz coach-zzz-2" d="M52.5 7.5h3.5l-3.4 3.6h3.5" stroke="#cbd5e1" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
  <g class="coach-fx coach-fx-chest">
    <circle cx="32" cy="34" r="24" stroke="#f5c35b" stroke-width="1.4" stroke-dasharray="4 3" opacity="0.72"/>
    <polygon points="10,20 11.4,23.2 14.6,24.4 11.4,25.6 10,28.8 8.6,25.6 5.4,24.4 8.6,23.2" fill="#fde047"/>
    <polygon points="54,20 55.4,23.2 58.6,24.4 55.4,25.6 54,28.8 52.6,25.6 49.4,24.4 52.6,23.2" fill="#f5c35b"/>
  </g>
  <g class="coach-body-rig">
    <g class="coach-feet">
      <path d="M23 55l-1.5 3.6M26.5 55.6v3.2M29.8 55l1 3" stroke="#f59e0b" stroke-width="2" stroke-linecap="round"/>
      <path d="M34.2 55l-1 3M37.5 55.6v3.2M41 55l1.5 3.6" stroke="#f59e0b" stroke-width="2" stroke-linecap="round"/>
    </g>
    <g class="coach-wing coach-wing-left">
      <path d="M18 35c-5.6 1.5-8.6 7.5-7.2 14.2 3.2 1.2 6.8-.4 8.8-3.8l1.6-7.8z" fill="#334155" stroke="#94a3b8" stroke-width="1.2" stroke-linejoin="round"/>
      <path d="M12.8 45.2c1.4-2.2 3.4-3.7 5.8-4.4" stroke="#38bdf8" stroke-width="1.2" stroke-linecap="round"/>
    </g>
    <g class="coach-wing coach-wing-right">
      <path d="M46 35c5.6 1.5 8.6 7.5 7.2 14.2-3.2 1.2-6.8-.4-8.8-3.8l-1.6-7.8z" fill="#334155" stroke="#94a3b8" stroke-width="1.2" stroke-linejoin="round"/>
      <path d="M51.2 45.2c-1.4-2.2-3.4-3.7-5.8-4.4" stroke="#38bdf8" stroke-width="1.2" stroke-linecap="round"/>
    </g>
    <path d="M17.5 41c0-6.8 6.5-11 14.5-11s14.5 4.2 14.5 11c0 9-5.8 14.8-14.5 14.8S17.5 50 17.5 41z" fill="#1e293b" stroke="#cbd5e1" stroke-width="1.25"/>
    <path d="M22.2 42.5c0-4.6 4.4-7.2 9.8-7.2s9.8 2.6 9.8 7.2c0 6.5-4.3 10.6-9.8 10.6s-9.8-4.1-9.8-10.6z" fill="#e2e8f0"/>
    <path d="M26.5 42.5l5.5 2.4 5.5-2.4" stroke="#94a3b8" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>
    <polygon class="coach-core" points="32,45.2 35,48.3 32,51.4 29,48.3" fill="#38bdf8" stroke="#0f172a" stroke-width="0.8"/>
    <g class="coach-head-rig">
      <g class="coach-crest">
        <path d="M20.5 18.2L14 9.5l10.2 5.4z" fill="#1e293b" stroke="#cbd5e1" stroke-width="1.2" stroke-linejoin="round"/>
        <path d="M16.2 12l4.4 2.8" stroke="#fbbf24" stroke-width="1.3" stroke-linecap="round"/>
        <path d="M43.5 18.2L50 9.5l-10.2 5.4z" fill="#1e293b" stroke="#cbd5e1" stroke-width="1.2" stroke-linejoin="round"/>
        <path d="M47.8 12l-4.4 2.8" stroke="#fbbf24" stroke-width="1.3" stroke-linecap="round"/>
      </g>
      <rect x="11.2" y="23.5" width="3.8" height="8.5" rx="1.9" fill="#475569" stroke="#cbd5e1" stroke-width="1"/>
      <rect x="49" y="23.5" width="3.8" height="8.5" rx="1.9" fill="#475569" stroke="#cbd5e1" stroke-width="1"/>
      <path d="M13.2 31.5c.8 2.8 3.2 4.3 6.2 4.6" stroke="#94a3b8" stroke-width="1.1" stroke-linecap="round"/>
      <circle cx="19.8" cy="36.2" r="1.4" fill="#38bdf8"/>
      <path d="M14.5 26.8c0-8.2 7.5-13.2 17.5-13.2s17.5 5 17.5 13.2c0 7.6-7.2 12.2-17.5 12.2S14.5 34.4 14.5 26.8z" fill="#1e293b" stroke="#cbd5e1" stroke-width="1.35"/>
      <polygon points="32,14.8 35.8,18.2 32,19.4 28.2,18.2" fill="#fbbf24"/>
      <rect class="coach-visor" x="16.8" y="19.8" width="30.4" height="14.2" rx="7" fill="#0b1220" stroke="#38bdf8" stroke-width="1.3"/>
      <path d="M21 21.8h10" stroke="rgba(224,242,254,0.28)" stroke-width="1.2" stroke-linecap="round"/>
      <path class="coach-rival-glint" d="M35.5 21.8l5.5 0M38 23.6l4.6 0" stroke="rgba(254,202,202,0.52)" stroke-width="1.1" stroke-linecap="round"/>
      <g class="coach-rival-band">
        <path d="M15.4 20.6c5.4-2.8 27.8-2.8 33.2 0l-0.6 3.1c-5.4-2.4-26.6-2.4-32 0z" fill="#e11d48" stroke="#fda4af" stroke-width="0.7" stroke-linejoin="round"/>
        <path class="coach-rival-tails" d="M47.8 21.2l5.8-2.2-1.8 2.8 4.4 1.2-7.8 0.9z" fill="#f43f5e" stroke="#fecdd3" stroke-width="0.55" stroke-linejoin="round"/>
        <polygon points="32,16.5 34.4,19.1 32,20.1 29.6,19.1" fill="#fde047"/>
      </g>
      <g class="coach-cheeks">
        <ellipse cx="20.6" cy="30.6" rx="2.4" ry="1.3" fill="#fb7185"/>
        <ellipse cx="43.4" cy="30.6" rx="2.4" ry="1.3" fill="#fb7185"/>
      </g>
      <g class="coach-eyes coach-eyes-open">
        <circle cx="24.6" cy="26.4" r="3.9" fill="#38bdf8"/>
        <circle cx="24.8" cy="26.5" r="2.1" fill="#082f49"/>
        <circle cx="23.7" cy="25.2" r="1.15" fill="#f8fafc"/>
        <circle cx="39.4" cy="26.4" r="3.9" fill="#38bdf8"/>
        <circle cx="39.6" cy="26.5" r="2.1" fill="#082f49"/>
        <circle cx="38.5" cy="25.2" r="1.15" fill="#f8fafc"/>
      </g>
      <g class="coach-rival-brows">
        <path class="coach-rival-brow-l" d="M20.8 23.1l6.4 1.7" stroke="#fb7185" stroke-width="1.8" stroke-linecap="round"/>
        <path class="coach-rival-brow-r" d="M36.8 23.8l6.6-2.3" stroke="#fb7185" stroke-width="1.8" stroke-linecap="round"/>
      </g>
      <g class="coach-brows-warm">
        <path d="M21.2 22.3c1.8-1.4 4.2-1.4 6-.1" stroke="#fde68a" stroke-width="1.4" stroke-linecap="round"/>
        <path d="M36.8 22.2c1.8-1.3 4.2-1.3 6 .1" stroke="#fde68a" stroke-width="1.4" stroke-linecap="round"/>
      </g>
      <g class="coach-eyes coach-eyes-happy">
        <path d="M21.2 27.6c1.5-3 5.2-3 6.8 0" stroke="#7dd3fc" stroke-width="2.4" stroke-linecap="round"/>
        <path d="M36 27.6c1.6-3 5.3-3 6.8 0" stroke="#7dd3fc" stroke-width="2.4" stroke-linecap="round"/>
      </g>
      <g class="coach-eyes coach-eyes-rest">
        <path d="M21.4 26.8c1.5 2.4 5.1 2.4 6.6 0" stroke="#93c5fd" stroke-width="2.1" stroke-linecap="round"/>
        <path d="M36 26.8c1.5 2.4 5.1 2.4 6.6 0" stroke="#93c5fd" stroke-width="2.1" stroke-linecap="round"/>
      </g>
      <path class="coach-rival-sweat" d="M46.4 21.8c0 0 2.6 3.5 2.6 5.2a2.6 2.6 0 1 1-5.2 0c0-1.7 2.6-5.2 2.6-5.2z" fill="#7dd3fc" stroke="#0c4a6e" stroke-width="0.65"/>
      <polygon class="coach-beak" points="29.4,29.2 34.6,29.2 32,33.6" fill="#fbbf24" stroke="#b45309" stroke-width="0.7" stroke-linejoin="round"/>
    </g>
  </g>
</svg>`;

const MASCOT_STYLES_CSS = `
.quiz-coach-mascot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  flex-shrink: 0;
  position: relative;
  user-select: none;
  pointer-events: none;
}
.quiz-coach-mascot .coach-svg {
  width: 100%;
  height: 100%;
  display: block;
  overflow: visible;
}
.quiz-coach-mascot .coach-body-rig,
.quiz-coach-mascot .coach-head-rig,
.quiz-coach-mascot .coach-wing,
.quiz-coach-mascot .coach-crest,
.quiz-coach-mascot .coach-eyes,
.quiz-coach-mascot .coach-beak,
.quiz-coach-mascot .coach-fx,
.quiz-coach-mascot .coach-core,
.quiz-coach-mascot .coach-spark {
  transform-box: fill-box;
}
.quiz-coach-mascot .coach-body-rig { transform-origin: 50% 85%; }
.quiz-coach-mascot .coach-head-rig { transform-origin: 50% 80%; transition: transform 240ms ease; }
.quiz-coach-mascot .coach-wing-left { transform-origin: 90% 22%; transition: transform 240ms ease; }
.quiz-coach-mascot .coach-wing-right { transform-origin: 10% 22%; transition: transform 240ms ease; }
.quiz-coach-mascot .coach-crest { transform-origin: 50% 85%; transition: transform 240ms ease; }
.quiz-coach-mascot .coach-eyes-open { transform-origin: 50% 50%; }
.quiz-coach-mascot .coach-beak { transform-origin: 50% 20%; }

.quiz-coach-mascot .coach-eyes-happy,
.quiz-coach-mascot .coach-eyes-rest,
.quiz-coach-mascot .coach-brows-warm,
.quiz-coach-mascot .coach-rival-band,
.quiz-coach-mascot .coach-rival-brows,
.quiz-coach-mascot .coach-rival-glint,
.quiz-coach-mascot .coach-rival-sweat,
.quiz-coach-mascot .coach-fx {
  opacity: 0;
  transition: opacity 200ms ease;
}
.quiz-coach-mascot .coach-rival-tails,
.quiz-coach-mascot .coach-rival-brow-l,
.quiz-coach-mascot .coach-rival-brow-r,
.quiz-coach-mascot .coach-rival-sweat {
  transform-box: fill-box;
  transform-origin: 50% 50%;
  transition: transform 220ms ease;
}
.quiz-coach-mascot.persona-rival .coach-rival-band,
.quiz-coach-mascot.persona-rival .coach-rival-glint,
.quiz-coach-mascot.persona-rival .coach-rival-brows {
  opacity: 1;
}
.quiz-coach-mascot.persona-rival .coach-visor { stroke: #f43f5e; }
.quiz-coach-mascot.persona-rival .coach-core { fill: #fb7185; }
.quiz-coach-mascot.persona-rival .coach-halo {
  fill: rgba(244, 63, 94, 0.14);
  stroke: rgba(251, 113, 133, 0.42);
}
.quiz-coach-mascot.persona-rival .coach-rival-tails {
  animation: coachHeadbandFlutter 1.8s ease-in-out infinite alternate;
}
.quiz-coach-mascot.persona-rival .coach-brows-warm { opacity: 0 !important; }
.quiz-coach-mascot.persona-rival.mood-rest .coach-rival-brows { opacity: 0.35; }
.quiz-coach-mascot.persona-rival.mood-encourage .coach-head-rig,
.quiz-coach-mascot.persona-rival.rival-smirk .coach-head-rig {
  transform: rotate(7deg) translateY(-1px);
}
.quiz-coach-mascot.persona-rival.mood-encourage .coach-rival-brow-r,
.quiz-coach-mascot.persona-rival.rival-smirk .coach-rival-brow-r {
  transform: translateY(-1.4px) rotate(-10deg);
}
.quiz-coach-mascot.persona-rival.mood-encourage .coach-rival-brow-l,
.quiz-coach-mascot.persona-rival.rival-smirk .coach-rival-brow-l {
  transform: translateY(0.8px) rotate(8deg);
}
.quiz-coach-mascot.persona-rival.mood-happy .coach-rival-sweat,
.quiz-coach-mascot.persona-rival.mood-cheer .coach-rival-sweat,
.quiz-coach-mascot.persona-rival.mood-chest .coach-rival-sweat,
.quiz-coach-mascot.persona-rival.rival-salty .coach-rival-sweat {
  opacity: 1;
  animation: coachSweatDrop 1.15s ease-in-out infinite;
}
.quiz-coach-mascot.persona-rival.mood-happy .coach-rival-brows,
.quiz-coach-mascot.persona-rival.mood-cheer .coach-rival-brows,
.quiz-coach-mascot.persona-rival.mood-chest .coach-rival-brows,
.quiz-coach-mascot.persona-rival.rival-salty .coach-rival-brows {
  opacity: 1;
}
.quiz-coach-mascot.persona-rival.mood-happy .coach-rival-brow-l,
.quiz-coach-mascot.persona-rival.mood-cheer .coach-rival-brow-l,
.quiz-coach-mascot.persona-rival.rival-salty .coach-rival-brow-l {
  transform: translateY(-1px) rotate(-16deg);
}
.quiz-coach-mascot.persona-rival.mood-happy .coach-rival-brow-r,
.quiz-coach-mascot.persona-rival.mood-cheer .coach-rival-brow-r,
.quiz-coach-mascot.persona-rival.rival-salty .coach-rival-brow-r {
  transform: translateY(-1px) rotate(16deg);
}
.quiz-coach-mascot.persona-rival.mood-chest .coach-visor { stroke: #f5c35b; }
.quiz-coach-mascot.persona-rival.mood-chest .coach-core { fill: #f5c35b; }
.quiz-coach-mascot.persona-rival.mood-chest .coach-halo {
  fill: rgba(245, 195, 91, 0.24);
  stroke: rgba(245, 195, 91, 0.72);
}
.quiz-coach-mascot .coach-cheeks {
  opacity: 0.22;
  transition: opacity 220ms ease;
}

.quiz-coach-mascot.mood-idle .coach-body-rig {
  animation: coachFloat 3.4s ease-in-out infinite;
}
.quiz-coach-mascot.mood-idle .coach-eyes-open {
  animation: coachBlink 4.8s ease-in-out infinite;
}

.quiz-coach-mascot.mood-thinking .coach-head-rig {
  transform: rotate(-7deg) translateY(-1px);
}
.quiz-coach-mascot.mood-thinking .coach-wing-left {
  transform: rotate(-16deg);
}
.quiz-coach-mascot.mood-thinking .coach-crest {
  transform: translateY(-1px) scaleY(1.06);
}
.quiz-coach-mascot.mood-thinking .coach-eyes-open {
  transform: translate(1px, -0.8px);
}
.quiz-coach-mascot.mood-thinking .coach-fx-think {
  opacity: 1;
}
.quiz-coach-mascot.mood-thinking .coach-think-d1 { animation: coachPulse 1.4s ease-in-out infinite; }
.quiz-coach-mascot.mood-thinking .coach-think-d2 { animation: coachPulse 1.4s ease-in-out 0.28s infinite; }
.quiz-coach-mascot.mood-thinking .coach-think-d3 { animation: coachPulse 1.4s ease-in-out 0.56s infinite; }

.quiz-coach-mascot.mood-happy .coach-eyes-open { opacity: 0; }
.quiz-coach-mascot.mood-happy .coach-eyes-happy { opacity: 1; }
.quiz-coach-mascot.mood-happy .coach-cheeks { opacity: 0.72; }
.quiz-coach-mascot.mood-happy .coach-wing-left { transform: rotate(22deg); }
.quiz-coach-mascot.mood-happy .coach-wing-right { transform: rotate(-22deg); }
.quiz-coach-mascot.mood-happy .coach-body-rig { animation: coachHop 0.72s ease-in-out infinite alternate; }
.quiz-coach-mascot.mood-happy .coach-fx-cheer { opacity: 0.85; }
.quiz-coach-mascot.mood-happy .coach-halo { fill: rgba(56, 189, 248, 0.22); stroke: rgba(125, 211, 252, 0.55); }

.quiz-coach-mascot.mood-cheer .coach-eyes-open { opacity: 0; }
.quiz-coach-mascot.mood-cheer .coach-eyes-happy { opacity: 1; }
.quiz-coach-mascot.mood-cheer .coach-eyes-happy path { stroke: #fde047; }
.quiz-coach-mascot.mood-cheer .coach-cheeks { opacity: 0.88; }
.quiz-coach-mascot.mood-cheer .coach-crest { transform: scale(1.08) translateY(-1px); }
.quiz-coach-mascot.mood-cheer .coach-wing-left { animation: coachFlapL 0.44s ease-in-out infinite alternate; }
.quiz-coach-mascot.mood-cheer .coach-wing-right { animation: coachFlapR 0.44s ease-in-out infinite alternate; }
.quiz-coach-mascot.mood-cheer .coach-body-rig { animation: coachCheerBounce 0.52s ease-in-out infinite alternate; }
.quiz-coach-mascot.mood-cheer .coach-beak { animation: coachTalk 0.42s ease-in-out infinite alternate; }
.quiz-coach-mascot.mood-cheer .coach-fx-cheer { opacity: 1; }
.quiz-coach-mascot.mood-cheer .coach-spark { animation: coachSparkle 0.9s ease-in-out infinite alternate; }
.quiz-coach-mascot.mood-cheer .coach-halo { fill: rgba(251, 191, 36, 0.22); stroke: rgba(251, 191, 36, 0.58); }
.quiz-coach-mascot.mood-cheer .coach-visor { stroke: #fbbf24; }
.quiz-coach-mascot.mood-cheer .coach-core { fill: #fbbf24; }

.quiz-coach-mascot.mood-encourage .coach-brows-warm { opacity: 1; }
.quiz-coach-mascot.mood-encourage .coach-cheeks { opacity: 0.65; }
.quiz-coach-mascot.mood-encourage .coach-head-rig { transform: rotate(4deg); }
.quiz-coach-mascot.mood-encourage .coach-wing-right { transform: rotate(-18deg) translateY(-1px); }
.quiz-coach-mascot.mood-encourage .coach-body-rig { animation: coachNod 1.8s ease-in-out infinite; }
.quiz-coach-mascot.mood-encourage .coach-halo { fill: rgba(52, 211, 153, 0.16); stroke: rgba(52, 211, 153, 0.45); }

.quiz-coach-mascot.mood-rest .coach-eyes-open { opacity: 0; }
.quiz-coach-mascot.mood-rest .coach-eyes-rest { opacity: 1; }
.quiz-coach-mascot.mood-rest .coach-crest { transform: scaleY(0.86) translateY(1.5px); }
.quiz-coach-mascot.mood-rest .coach-wing-left { transform: rotate(-8deg) translateY(1px); }
.quiz-coach-mascot.mood-rest .coach-wing-right { transform: rotate(8deg) translateY(1px); }
.quiz-coach-mascot.mood-rest .coach-body-rig { animation: coachBreathe 3.8s ease-in-out infinite; }
.quiz-coach-mascot.mood-rest .coach-fx-rest { opacity: 1; }
.quiz-coach-mascot.mood-rest .coach-zzz-1 { animation: coachDrift 2.6s ease-in-out infinite; }
.quiz-coach-mascot.mood-rest .coach-zzz-2 { animation: coachDrift 2.6s ease-in-out 0.9s infinite; }
.quiz-coach-mascot.mood-rest .coach-visor { stroke: #64748b; }
.quiz-coach-mascot.mood-rest .coach-halo { fill: rgba(148, 163, 184, 0.12); stroke: rgba(148, 163, 184, 0.28); }

.quiz-coach-mascot.mood-chest .coach-eyes-open { opacity: 0; }
.quiz-coach-mascot.mood-chest .coach-eyes-happy { opacity: 1; }
.quiz-coach-mascot.mood-chest .coach-eyes-happy path { stroke: #f5c35b; }
.quiz-coach-mascot.mood-chest .coach-cheeks { opacity: 0.9; }
.quiz-coach-mascot.mood-chest .coach-fx-chest { opacity: 1; }
.quiz-coach-mascot.mood-chest .coach-fx-cheer { opacity: 1; }
.quiz-coach-mascot.mood-chest .coach-body-rig { animation: coachChestGlow 0.85s ease-in-out infinite alternate; }
.quiz-coach-mascot.mood-chest .coach-wing-left { animation: coachFlapL 0.56s ease-in-out infinite alternate; }
.quiz-coach-mascot.mood-chest .coach-wing-right { animation: coachFlapR 0.56s ease-in-out infinite alternate; }
.quiz-coach-mascot.mood-chest .coach-visor { stroke: #f5c35b; }
.quiz-coach-mascot.mood-chest .coach-core { fill: #f5c35b; }
.quiz-coach-mascot.mood-chest .coach-halo { fill: rgba(245, 195, 91, 0.24); stroke: rgba(245, 195, 91, 0.72); }

@keyframes coachFloat {
  0%, 100% { transform: translateY(0px); }
  50% { transform: translateY(-2.2px); }
}
@keyframes coachBlink {
  0%, 44%, 48%, 100% { transform: scaleY(1); }
  46% { transform: scaleY(0.14); }
}
@keyframes coachPulse {
  0%, 100% { opacity: 0.35; transform: scale(0.88); }
  50% { opacity: 1; transform: scale(1.18); }
}
@keyframes coachHop {
  from { transform: translateY(0px); }
  to { transform: translateY(-3px); }
}
@keyframes coachCheerBounce {
  from { transform: translateY(0px) scale(1); }
  to { transform: translateY(-4px) scale(1.04); }
}
@keyframes coachChestGlow {
  from { transform: translateY(0px) scale(1); }
  to { transform: translateY(-3.2px) scale(1.03); }
}
@keyframes coachFlapL {
  from { transform: rotate(12deg); }
  to { transform: rotate(38deg); }
}
@keyframes coachFlapR {
  from { transform: rotate(-12deg); }
  to { transform: rotate(-38deg); }
}
@keyframes coachTalk {
  from { transform: scaleY(1); }
  to { transform: scaleY(1.22); }
}
@keyframes coachSparkle {
  from { transform: scale(0.82); opacity: 0.65; }
  to { transform: scale(1.18); opacity: 1; }
}
@keyframes coachNod {
  0%, 100% { transform: translateY(0px) rotate(0deg); }
  50% { transform: translateY(1.4px) rotate(2.5deg); }
}
@keyframes coachBreathe {
  0%, 100% { transform: translateY(0px) scaleY(1); }
  50% { transform: translateY(1.2px) scaleY(0.975); }
}
@keyframes coachDrift {
  0% { opacity: 0; transform: translate(0px, 2px); }
  40% { opacity: 0.95; }
  100% { opacity: 0; transform: translate(2px, -4px); }
}
@keyframes coachHeadbandFlutter {
  from { transform: rotate(-6deg) scaleX(0.95); }
  to { transform: rotate(8deg) scaleX(1.06); }
}
@keyframes coachSweatDrop {
  0%, 100% { transform: translateY(-1px) scale(0.95); }
  55% { transform: translateY(1.8px) scale(1.06); }
}
@media (prefers-reduced-motion: reduce) {
  .quiz-coach-mascot * {
    animation: none !important;
    transition: none !important;
  }
}
`;

function ensureMascotStyles(): void {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById(STYLE_ELEMENT_ID)) return;
  const styleEl = document.createElement('style');
  styleEl.id = STYLE_ELEMENT_ID;
  styleEl.textContent = MASCOT_STYLES_CSS;
  document.head.appendChild(styleEl);
}

function getAudioCtor(): (new () => AudioContext) | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function getSpeechSynth(): SpeechSynthesis | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  if (typeof SpeechSynthesisUtterance === 'undefined') return null;
  try {
    return window.speechSynthesis ?? null;
  } catch {
    return null;
  }
}

function readStoredVoiceEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(VOICE_STORAGE_KEY);
    if (raw === null) return true;
    const normalized = raw.trim().toLowerCase();
    return normalized !== '0' && normalized !== 'false' && normalized !== 'off';
  } catch {
    return true;
  }
}

function writeStoredVoiceEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOICE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // 隐私模式或无痕存储受限时静默忽略
  }
}

function readStoredPersona(): CoachPersona {
  if (typeof window === 'undefined') return 'rival';
  try {
    const raw = window.localStorage.getItem(PERSONA_STORAGE_KEY);
    if (raw === null) return 'rival';
    const normalized = raw.trim().toLowerCase();
    return normalized === 'warm' ? 'warm' : 'rival';
  } catch {
    return 'rival';
  }
}

function writeStoredPersona(persona: CoachPersona): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PERSONA_STORAGE_KEY, persona);
  } catch {
    // 隐私模式或无痕存储受限时静默忽略
  }
}

function scoreZhVoice(voice: SpeechSynthesisVoice): number {
  const lang = (voice.lang || '').toLowerCase();
  if (!lang.startsWith('zh')) return -1;
  const name = voice.name || '';
  let score = 10;
  if (lang === 'zh-cn' || lang === 'zh_cn' || lang === 'zh-hans-cn') score += 40;
  else if (lang.startsWith('zh-hans') || lang === 'zh-sg') score += 26;
  else if (lang.startsWith('zh-tw') || lang.startsWith('zh-hk')) score += 16;

  if (PREFERRED_FEMALE_ZH_PATTERNS.some((re) => re.test(name))) score += 30;
  if (LIKELY_MALE_ZH_PATTERNS.some((re) => re.test(name))) score -= 22;
  if (voice.localService) score += 4;
  return score;
}

function selectBestZhVoice(synth: SpeechSynthesis): SpeechSynthesisVoice | null {
  let voices: SpeechSynthesisVoice[] = [];
  try {
    voices = synth.getVoices();
  } catch {
    return null;
  }
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;
  for (const voice of voices) {
    const s = scoreZhVoice(voice);
    if (s > bestScore) {
      bestScore = s;
      best = voice;
    }
  }
  return best;
}

/** 创建内联 SVG 赛博猫头鹰领航员/嘴硬宿敌吉祥物元素 */
export function createCoachMascotEl(
  mood: CoachMood = 'idle',
  persona: CoachPersona = 'rival',
): {
  el: HTMLElement;
  setMood: (m: CoachMood) => void;
  setPersona: (p: CoachPersona) => void;
} {
  ensureMascotStyles();
  const wrapper = document.createElement('div');
  wrapper.className = 'quiz-coach-mascot';
  wrapper.setAttribute('role', 'img');
  wrapper.innerHTML = MASCOT_SVG_MARKUP;

  const setMood = (next: CoachMood): void => {
    const resolved: CoachMood = ALL_MOODS.includes(next) ? next : 'idle';
    for (const m of ALL_MOODS) {
      wrapper.classList.remove(`mood-${m}`);
    }
    wrapper.classList.add(`mood-${resolved}`);
  };

  const setPersona = (next: CoachPersona): void => {
    const resolved: CoachPersona = ALL_PERSONAS.includes(next) ? next : 'rival';
    for (const p of ALL_PERSONAS) {
      wrapper.classList.remove(`persona-${p}`);
    }
    wrapper.classList.add(`persona-${resolved}`);
    wrapper.setAttribute(
      'aria-label',
      resolved === 'rival' ? '嘴硬宿敌小羽' : '小羽领航员',
    );
  };

  setPersona(persona);
  setMood(mood);
  return { el: wrapper, setMood, setPersona };
}

/** 答题教练：双人格（嘴硬宿敌 / 暖心领航员）语音播报 + 柔和 Web Audio 微音效 */
export class QuizCoach {
  private muted: boolean;
  private voiceEnabled: boolean;
  private persona: CoachPersona;
  private disposed = false;

  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private busNode: AudioNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private iosUnlocked = false;

  private cachedVoice: SpeechSynthesisVoice | null = null;
  private voicesListenerAttached = false;
  private readonly lastLineIndex = new Map<string, number>();
  private lastSpeechEvent: CoachLineEvent = 'welcome';
  private lastVerdict: 'correct' | 'wrong' | 'too_fast' | null = null;
  private lastWrongRun = 0;
  private goldChestStreak = 0;
  private lastGoldChestTone: GoldChestRivalTone = 'taunt';
  private lastSpokenText = '';
  private blipTimers: number[] = [];
  private voiceAudio: HTMLAudioElement | null = null;
  private speakingListener: ((speaking: boolean) => void) | null = null;
  private pendingVoiceSeq = 0;
  private activeClipSeq = 0;
  private activeVoiceUrl = '';
  private activeDuckWatchdog: number | null = null;

  private readonly onVoicesChanged = (): void => {
    const synth = getSpeechSynth();
    if (synth) {
      this.cachedVoice = selectBestZhVoice(synth);
    }
  };

  constructor(initialMuted = false) {
    this.muted = Boolean(initialMuted);
    this.voiceEnabled = readStoredVoiceEnabled();
    this.persona = readStoredPersona();
    void loadVoiceManifest();
  }

  resetMemory(): void {
    this.lastVerdict = null;
    this.lastWrongRun = 0;
    this.goldChestStreak = 0;
    this.lastGoldChestTone = 'taunt';
    this.lastSpokenText = '';
    this.lastLineIndex.clear();
    this.cancelSpeech();
  }

  getLastGoldChestTone(): GoldChestRivalTone {
    return this.lastGoldChestTone;
  }

  setSpeakingListener(cb: ((speaking: boolean) => void) | null): void {
    this.speakingListener = cb;
  }

  getPersona(): CoachPersona {
    return this.persona;
  }

  setPersona(p: CoachPersona): void {
    const resolved: CoachPersona = ALL_PERSONAS.includes(p) ? p : 'rival';
    this.persona = resolved;
    writeStoredPersona(resolved);
  }

  isVoiceEnabled(): boolean {
    return this.voiceEnabled;
  }

  setVoiceEnabled(on: boolean): void {
    const next = Boolean(on);
    this.voiceEnabled = next;
    writeStoredVoiceEnabled(next);
    if (!next) {
      this.cancelSpeech();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
    if (this.muted) {
      this.cancelSpeech();
    }
  }

  unlock(): void {
    if (this.disposed) return;
    const synth = getSpeechSynth();
    if (synth && !this.cachedVoice) {
      this.cachedVoice = selectBestZhVoice(synth);
    }
    void loadVoiceManifest();
    const audioEl = this.ensureVoiceAudio();
    if (audioEl) {
      unlockHtmlAudioElement(audioEl);
    }

    const ctx = this.ensureAudio();
    if (!ctx) return;

    try {
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined);
      }
      if (!this.iosUnlocked) {
        // iOS Safari 首次手势播放 1 采样静音缓冲以彻底解锁输出管线
        const silent = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = silent;
        src.connect(ctx.destination);
        src.start(0);
        this.iosUnlocked = true;
      }
    } catch {
      // 无头环境或浏览器限制下静默忽略
    }
  }

  speakLine(event: CoachLineEvent): string {
    this.lastSpeechEvent = event;
    const text = this.pickLine(event);
    this.lastSpokenText = text;
    if (text && !this.muted && this.voiceEnabled && !this.disposed) {
      void this.playVoiceClip(text);
    }
    return text;
  }

  /**
   * 具备记忆与连贯性的对话入口：
   * 根据上一题对错、连错次数、当前比分、第几题以及上一轮宝箱结果自然接话
   */
  speakContext(ctx: QuizDialogueContext): string {
    this.lastSpeechEvent = ctx.event;
    const prevVerdict = this.lastVerdict;
    const prevWrongRun = this.lastWrongRun;

    const text =
      this.persona === 'rival'
        ? this.pickRivalContextLine(ctx, prevVerdict, prevWrongRun)
        : this.pickLine(ctx.event);

    if (ctx.resetRound) {
      this.lastVerdict = null;
      this.lastWrongRun = 0;
    } else if (ctx.verdict) {
      this.lastVerdict = ctx.verdict;
      if (ctx.verdict === 'wrong') {
        this.lastWrongRun = Math.max(prevWrongRun + 1, ctx.consecutiveWrong);
      } else if (ctx.verdict === 'correct' || ctx.verdict === 'too_fast') {
        this.lastWrongRun = 0;
      }
    }

    this.lastSpokenText = text;
    if (text && !this.muted && this.voiceEnabled && !this.disposed) {
      void this.playVoiceClip(text);
    }
    return text;
  }

  speakCustom(text: string): void {
    const cleaned = text.trim();
    if (!cleaned || this.muted || !this.voiceEnabled || this.disposed) return;
    void this.playVoiceClip(cleaned);
  }

  cancelSpeech(): void {
    this.pendingVoiceSeq += 1;
    if (this.activeDuckWatchdog !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.activeDuckWatchdog);
      this.activeDuckWatchdog = null;
    }
    if (this.blipTimers.length > 0 && typeof window !== 'undefined') {
      for (const id of this.blipTimers) {
        window.clearTimeout(id);
      }
      this.blipTimers = [];
    }
    if (this.voiceAudio) {
      try {
        this.voiceAudio.pause();
        this.voiceAudio.currentTime = 0;
      } catch {
        // ignore
      }
    }
    this.speakingListener?.(false);
  }

  /** 轻触选项：柔和陶瓷/木质轻点 */
  playSelect(): void {
    const audio = this.readyAudio();
    if (!audio) return;
    const { ctx, now } = audio;
    this.playTone(ctx, {
      type: 'sine',
      freq: 660,
      endFreq: 510,
      start: now,
      duration: 0.055,
      gain: 0.34,
      attack: 0.004,
    });
    this.playNoiseBurst(ctx, {
      start: now,
      duration: 0.022,
      gain: 0.14,
      filterType: 'bandpass',
      frequency: 1900,
      q: 2.6,
    });
  }

  /** 答对提示音：宿敌模式为干脆利落双点亮铃 + 升调电铃；暖心模式为五声音阶马林巴/风铃 */
  playCorrect(streak = 1): void {
    const audio = this.readyAudio();
    if (!audio) return;
    const { ctx, now } = audio;
    const safeStreak = Number.isFinite(streak) ? streak : 1;
    const s = Math.max(1, Math.min(5, Math.floor(safeStreak)));
    const motifs: ReadonlyArray<readonly number[]> = [
      [523.25, 659.25, 783.99],
      [587.33, 783.99, 880.0],
      [659.25, 783.99, 1046.5],
      [783.99, 880.0, 1174.66],
      [783.99, 1046.5, 1318.51, 1567.98],
    ];
    const notes = motifs[s - 1];

    if (this.persona === 'rival') {
      // 利落得分跳音
      this.playTone(ctx, {
        type: 'triangle',
        freq: 820 + s * 40,
        endFreq: 980 + s * 55,
        start: now,
        duration: 0.048,
        gain: 0.28,
        attack: 0.004,
      });
      // 升调清脆电铃
      notes.forEach((freq, i) => {
        const start = now + 0.042 + i * 0.048;
        const isLast = i === notes.length - 1;
        this.playMalletBell(ctx, freq, start, isLast ? 0.36 : 0.18, isLast ? 0.52 : 0.38);
      });
      return;
    }

    notes.forEach((freq, i) => {
      const start = now + i * 0.058;
      const isLast = i === notes.length - 1;
      this.playMalletBell(ctx, freq, start, isLast ? 0.34 : 0.2, isLast ? 0.56 : 0.44);
    });
  }

  /** 订正成功：温暖上扬双和弦 */
  playRetrySuccess(): void {
    const audio = this.readyAudio();
    if (!audio) return;
    const { ctx, now } = audio;
    const chordA = [349.23, 440.0, 523.25];
    const chordB = [392.0, 523.25, 659.25];
    for (const freq of chordA) {
      this.playTone(ctx, {
        type: 'triangle',
        freq,
        start: now,
        duration: 0.22,
        gain: 0.2,
        attack: 0.01,
      });
    }
    for (const freq of chordB) {
      this.playMalletBell(ctx, freq, now + 0.11, 0.38, 0.22);
    }
  }

  /** 答错轻提示：宿敌模式为俏皮短促低哑吐槽滑音（零刺耳锯齿）；暖心模式为温柔木质双步 */
  playWrongSoft(): void {
    const audio = this.readyAudio();
    if (!audio) return;
    const { ctx, now } = audio;

    if (this.persona === 'rival') {
      // 短促低哑吐槽双点（无锯齿波、不刺耳）
      this.playTone(ctx, {
        type: 'triangle',
        freq: 392,
        endFreq: 350,
        start: now,
        duration: 0.075,
        gain: 0.3,
        attack: 0.005,
        lowpassHz: 1100,
      });
      this.playTone(ctx, {
        type: 'sine',
        freq: 345,
        endFreq: 205,
        start: now + 0.068,
        duration: 0.165,
        gain: 0.28,
        attack: 0.008,
      });
      return;
    }

    const steps = [
      { f: 329.63, ef: 315, t: 0 },
      { f: 293.66, ef: 278, t: 0.1 },
    ];
    for (const step of steps) {
      this.playTone(ctx, {
        type: 'triangle',
        freq: step.f,
        endFreq: step.ef,
        start: now + step.t,
        duration: 0.13,
        gain: 0.34,
        attack: 0.008,
        lowpassHz: 920,
      });
    }
  }

  /** 答题过快：俏皮轻快双点气泡音 */
  playTooFast(): void {
    const audio = this.readyAudio();
    if (!audio) return;
    const { ctx, now } = audio;
    this.playTone(ctx, {
      type: 'sine',
      freq: 540,
      endFreq: 660,
      start: now,
      duration: 0.068,
      gain: 0.32,
      attack: 0.005,
    });
    this.playTone(ctx, {
      type: 'sine',
      freq: 620,
      endFreq: 490,
      start: now + 0.078,
      duration: 0.075,
      gain: 0.3,
      attack: 0.005,
    });
  }

  /** 宝箱空投：下落哨声 -> 缓冲着陆咚声 -> 闪烁星光（黄金档含 4 音凯旋号角） */
  playChestDrop(tier: string): void {
    const audio = this.readyAudio();
    if (!audio) return;
    const { ctx, now } = audio;
    const key = String(tier || '').toLowerCase();

    // 1. 轻快下落哨声
    this.playTone(ctx, {
      type: 'sine',
      freq: 1120,
      endFreq: 350,
      start: now,
      duration: 0.27,
      gain: 0.22,
      attack: 0.025,
    });

    // 2. 缓冲软垫着陆低音
    const land = now + 0.27;
    this.playTone(ctx, {
      type: 'sine',
      freq: 150,
      endFreq: 52,
      start: land,
      duration: 0.19,
      gain: 0.62,
      attack: 0.006,
    });
    this.playNoiseBurst(ctx, {
      start: land,
      duration: 0.095,
      gain: 0.2,
      filterType: 'lowpass',
      frequency: 340,
      q: 1,
    });

    // 3. 分档位星光 / 黄金凯旋号角
    const chimeStart = land + 0.085;
    if (key === 'gold') {
      const fanfare = [523.25, 659.25, 783.99, 1046.5];
      fanfare.forEach((freq, i) => {
        const t = chimeStart + i * 0.095;
        const isFinal = i === fanfare.length - 1;
        this.playMalletBell(ctx, freq, t, isFinal ? 0.54 : 0.22, isFinal ? 0.58 : 0.44);
        this.playTone(ctx, {
          type: 'triangle',
          freq: freq * 0.5,
          start: t,
          duration: isFinal ? 0.48 : 0.18,
          gain: 0.18,
          attack: 0.008,
          lowpassHz: 1400,
        });
      });
      this.playMalletBell(ctx, 1567.98, chimeStart + 0.34, 0.45, 0.24);
    } else if (key === 'silver') {
      [659.25, 783.99, 1046.5].forEach((freq, i) => {
        this.playMalletBell(ctx, freq, chimeStart + i * 0.075, i === 2 ? 0.42 : 0.22, 0.42);
      });
    } else if (key === 'bronze') {
      [523.25, 783.99].forEach((freq, i) => {
        this.playMalletBell(ctx, freq, chimeStart + i * 0.085, 0.32, 0.38);
      });
    } else {
      [440.0, 523.25].forEach((freq, i) => {
        this.playMalletBell(ctx, freq, chimeStart + i * 0.085, 0.3, 0.34);
      });
    }
  }

  /** 宝箱摇晃：闷响卡扣期待节奏 */
  playChestShake(): void {
    const audio = this.readyAudio();
    if (!audio) return;
    const { ctx, now } = audio;
    const offsets = [0, 0.095, 0.175, 0.245];
    offsets.forEach((off, i) => {
      const start = now + off;
      const pitch = 250 + i * 32;
      this.playTone(ctx, {
        type: 'triangle',
        freq: pitch,
        endFreq: pitch * 0.72,
        start,
        duration: 0.055,
        gain: 0.28 + i * 0.03,
        attack: 0.004,
        lowpassHz: 850,
      });
      this.playNoiseBurst(ctx, {
        start,
        duration: 0.036,
        gain: 0.22 + i * 0.025,
        filterType: 'bandpass',
        frequency: 1120 + i * 160,
        q: 2.2,
      });
    });
  }

  /** 宝箱开启：上行竖琴琶音扫弦 + 温暖大九和弦庆祝绽放 */
  playChestOpen(tier: string): void {
    const audio = this.readyAudio();
    if (!audio) return;
    const { ctx, now } = audio;
    const key = String(tier || '').toLowerCase();

    const harpNotes =
      key === 'gold'
        ? [523.25, 587.33, 659.25, 783.99, 880.0, 987.77, 1046.5, 1174.66, 1318.51]
        : key === 'silver'
          ? [523.25, 659.25, 783.99, 880.0, 987.77, 1046.5, 1174.66]
          : [440.0, 523.25, 659.25, 783.99, 987.77, 1046.5];

    harpNotes.forEach((freq, i) => {
      this.playMalletBell(ctx, freq, now + i * 0.036, 0.34, 0.22 + Math.min(0.08, i * 0.01));
    });

    const chordStart = now + harpNotes.length * 0.036 + 0.02;
    // 大九和弦 Cmaj9：根音 + 大三 + 纯五 + 大七 + 大九
    const maj9 =
      key === 'gold' || key === 'silver'
        ? [523.25, 659.25, 783.99, 987.77, 1174.66]
        : [392.0, 493.88, 587.33, 739.99, 880.0];

    maj9.forEach((freq, idx) => {
      this.playTone(ctx, {
        type: idx % 2 === 0 ? 'triangle' : 'sine',
        freq,
        start: chordStart,
        duration: 0.78,
        gain: 0.16,
        attack: 0.022,
        lowpassHz: 3200,
      });
    });
    this.playMalletBell(ctx, maj9[maj9.length - 1] * 1.333, chordStart + 0.06, 0.62, 0.12);
  }

  /** 专注力恢复：清脆明亮三音上扬风铃 */
  playFocusRecover(): void {
    const audio = this.readyAudio();
    if (!audio) return;
    const { ctx, now } = audio;
    const notes = [659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      this.playMalletBell(ctx, freq, now + i * 0.065, i === 2 ? 0.36 : 0.22, 0.42);
    });
  }

  dispose(): void {
    this.disposed = true;
    this.cancelSpeech();
    this.speakingListener = null;
    this.voiceAudio = null;
    this.detachVoicesListener();

    const ctx = this.ctx;
    this.ctx = null;
    this.masterGain = null;
    this.busNode = null;
    this.noiseBuffer = null;
    this.iosUnlocked = false;

    if (ctx) {
      try {
        void ctx.close().catch(() => undefined);
      } catch {
        // 静默忽略
      }
    }
  }

  private pickDistinct(pool: readonly string[], cacheKey: string): string {
    if (!pool || pool.length === 0) return '';
    if (pool.length === 1) return pool[0];
    const prev = this.lastLineIndex.get(cacheKey) ?? -1;
    let idx = Math.floor(Math.random() * pool.length);
    for (let attempt = 0; attempt < pool.length; attempt++) {
      if (idx !== prev && pool[idx] !== this.lastSpokenText) break;
      idx = (idx + 1) % pool.length;
    }
    this.lastLineIndex.set(cacheKey, idx);
    return pool[idx];
  }

  private pickRivalContextLine(
    ctx: QuizDialogueContext,
    prevVerdict: 'correct' | 'wrong' | 'too_fast' | null,
    prevWrongRun: number,
  ): string {
    const { event, youScore, rivalScore, roundProgress, roundSize, consecutiveWrong, prevRoundTier } = ctx;
    const isRoundEnd = roundSize > 0 && roundProgress >= roundSize;

    // 1. 开场或切换回答题抽屉：短句带刺记住上轮或当前比分
    if (event === 'welcome') {
      if (roundProgress > 0 && roundProgress < roundSize) {
        if (youScore > rivalScore) {
          return this.pickDistinct(
            ['先让你一会！', '得意啥，还没完！'],
            'ctx:welcome_lead',
          );
        }
        if (rivalScore > youScore) {
          return this.pickDistinct(
            ['被我压着打咯！', '追得上吗你？'],
            'ctx:welcome_behind',
          );
        }
        return this.pickDistinct(
          ['平局，看谁翻车！', '下题揭穿你！'],
          'ctx:welcome_tie',
        );
      }

      if (prevRoundTier === 'gold') {
        return this.pickDistinct(
          ['上局纯属蒙的！', '金箱借你玩玩！', '这局让你原形毕露！'],
          'ctx:welcome_gold',
        );
      }
      if (prevRoundTier === 'silver') {
        return this.pickDistinct(
          ['上局差一题，笑死！', '银箱还拿出来？'],
          'ctx:welcome_silver',
        );
      }
      if (prevRoundTier === 'bronze') {
        return this.pickDistinct(
          ['铜箱也敢再来？', '上局差点输我！'],
          'ctx:welcome_bronze',
        );
      }
      if (prevRoundTier === 'consolation') {
        return this.pickDistinct(
          ['手下败将又来了？', '还想来送分？'],
          'ctx:welcome_loss',
        );
      }
      return this.pickLine('welcome');
    }

    // 2. 太快乱点（含第 5 题手快飞掉金箱）
    if (event === 'too_fast') {
      if (isRoundEnd && youScore === roundSize - 1) {
        return this.pickDistinct(
          ['手快把金箱飞啦！', '就差读那两秒！'],
          'ctx:toofast_end_spoiled',
        );
      }
      if (prevVerdict === 'too_fast') {
        return this.pickDistinct(
          ['又乱点？闭眼猜？', '用脚按屏幕呢？'],
          'ctx:toofast_repeat',
        );
      }
      if (prevVerdict === 'wrong') {
        return this.pickDistinct(
          ['刚错还瞎按！', '破罐破摔咯？'],
          'ctx:toofast_after_wrong',
        );
      }
      return this.pickLine('too_fast');
    }

    // 3. 答错：犀利递进暴击
    if (event === 'wrong') {
      if (isRoundEnd) {
        if (youScore === roundSize - 1 && rivalScore === 1) {
          return this.pickDistinct(
            ['金箱飞走咯，笑死！', '就差最后一题！'],
            'ctx:wrong_end_spoiled',
          );
        }
        if (youScore === 0) {
          return this.pickDistinct(
            ['5比0！去睡觉吧！', '全错，你是9漏鱼？'],
            'ctx:wrong_end_0',
          );
        }
        if (youScore <= 2) {
          return this.pickDistinct(
            ['输成这样，吃饭去！', '就这？我闭眼赢！'],
            'ctx:wrong_end_loss',
          );
        }
        return this.pickDistinct(
          ['最后一题还是错！', '3比2险胜？下次平你！'],
          'ctx:wrong_end_bronze',
        );
      }

      if (consecutiveWrong >= 3) {
        return this.pickDistinct(
          [
            '你还不如去睡觉！',
            '你是9漏鱼吧！',
            '你只会干饭吗？',
            '你睡着了吗？',
            '乱选都比你对！',
            '我闭眼都能赢你！',
          ],
          'ctx:wrong_3plus',
        );
      }
      if (consecutiveWrong === 2) {
        return this.pickDistinct(
          ['就这？', '又是送分！', '你是9漏鱼吧！', '乱选都比你对！', '你睡着了吗？'],
          'ctx:wrong_2',
        );
      }
      if (prevVerdict === 'correct') {
        return this.pickDistinct(
          ['刚蒙对就翻车！', '一秒打回原形！', '上题真是蒙的！', '飘了？直接错！'],
          'ctx:wrong_after_correct',
        );
      }
      if (prevVerdict === 'too_fast') {
        return this.pickDistinct(
          ['瞎按果然错！', '急什么，送分呢？'],
          'ctx:wrong_after_fast',
        );
      }
      if (rivalScore === youScore && roundProgress > 0) {
        return this.pickDistinct(
          ['追平了，慌不慌？', '平咯，你完蛋了！'],
          'ctx:wrong_tie',
        );
      }
      return this.pickLine('wrong');
    }

    // 4. 订正答对（50% 概率认输服气，50% 走嘴硬嘴炮池）
    if (event === 'retry_correct') {
      if (ctx.verdict === 'correct' && Math.random() < 0.5) {
        return this.pickDistinct(RIVAL_CONCEDE_SINGLE_LINES, 'ctx:concede_single');
      }
      if (prevWrongRun >= 2) {
        return this.pickDistinct(
          ['总算不是9漏鱼！', '兜圈子总算对了！'],
          'ctx:retry_after_streak_wrong',
        );
      }
      return this.pickLine('retry_correct');
    }

    // 5. 答对 / 连对（50% 概率走认输服气池，50% 概率走嘴硬嘴炮池）
    if (
      event === 'correct' ||
      event === 'streak2' ||
      event === 'streak3' ||
      event === 'streak4' ||
      event === 'streak5'
    ) {
      const lostRoundDespiteCorrect =
        isRoundEnd && ctx.verdict === 'correct' && youScore < Math.ceil(roundSize / 2);

      if (ctx.verdict === 'correct' && !lostRoundDespiteCorrect && Math.random() < 0.5) {
        const isVictoryTier =
          event === 'streak5' || (isRoundEnd && youScore >= Math.ceil(roundSize / 2));
        if (isVictoryTier) {
          return this.pickDistinct(RIVAL_CONCEDE_VICTORY_LINES, 'ctx:concede_victory');
        }
        if (event === 'streak2' || event === 'streak3' || event === 'streak4' || ctx.streak >= 2) {
          return this.pickDistinct(RIVAL_CONCEDE_STREAK_LINES, 'ctx:concede_streak');
        }
        return this.pickDistinct(RIVAL_CONCEDE_SINGLE_LINES, 'ctx:concede_single');
      }

      if (isRoundEnd && ctx.verdict === 'correct') {
        if (youScore >= roundSize) {
          return this.pickDistinct(
            ['开挂了吧你？', '算你狠，不服！'],
            'ctx:win_5_0',
          );
        }
        if (youScore === roundSize - 1) {
          return this.pickDistinct(
            ['4比1，照样扣你1分！'],
            'ctx:win_4_1',
          );
        }
        if (youScore === 3) {
          return this.pickDistinct(
            ['险胜1分，得意啥！'],
            'ctx:win_3_2',
          );
        }
        return this.pickDistinct(
          ['对也没用，我赢了！'],
          'ctx:end_correct_still_lost',
        );
      }

      if (ctx.verdict === 'correct' && (prevVerdict === 'wrong' || prevWrongRun >= 1)) {
        if (prevWrongRun >= 2) {
          return this.pickDistinct(
            ['哟，终于睡醒了？', '蒙对一次就笑？'],
            'ctx:correct_wakeup',
          );
        }
        if (youScore === rivalScore) {
          return this.pickDistinct(
            ['平而已，下题错！'],
            'ctx:correct_comeback_tie',
          );
        }
        return this.pickDistinct(
          ['蒙回一分而已！', '刚才手滑了？'],
          'ctx:correct_after_wrong',
        );
      }

      if (ctx.verdict === 'correct' && prevVerdict === 'too_fast') {
        return this.pickDistinct(
          ['早看题不就对了！'],
          'ctx:correct_after_fast',
        );
      }

      if (youScore === roundSize - 1 && rivalScore === 0) {
        return this.pickDistinct(
          ['别想5比0，看题！', '金箱？想得美！'],
          'ctx:match_point_4_0',
        );
      }
      if (youScore === 3 && rivalScore === 1) {
        return this.pickDistinct(
          ['别笑，还能翻车！'],
          'ctx:score_3_1',
        );
      }
      if (youScore === 2 && rivalScore === 2) {
        return this.pickDistinct(
          ['平了，谁先翻车！'],
          'ctx:score_2_2',
        );
      }
    }

    return this.pickLine(event);
  }

  private pickLine(event: CoachLineEvent): string {
    if (this.persona === 'rival') {
      if (event === 'chest_drop_gold') {
        this.goldChestStreak += 1;
        const concedeRate = this.goldChestStreak >= 2 ? 0.85 : 0.65;
        if (Math.random() < concedeRate) {
          if (Math.random() < 0.5) {
            this.lastGoldChestTone = 'robbed';
            return this.pickDistinct(RIVAL_GOLD_DROP_ROBBED_LINES, 'rival:gold_drop_robbed');
          }
          this.lastGoldChestTone = 'tribute';
          return this.pickDistinct(RIVAL_GOLD_DROP_TRIBUTE_LINES, 'rival:gold_drop_tribute');
        }
        this.lastGoldChestTone = 'taunt';
      } else if (
        event === 'chest_drop_silver' ||
        event === 'chest_drop_bronze' ||
        event === 'chest_drop_consolation'
      ) {
        this.goldChestStreak = 0;
      } else if (event === 'chest_open_ticket') {
        const concedeRate = this.goldChestStreak >= 2 ? 0.85 : 0.65;
        if (Math.random() < concedeRate) {
          return this.pickDistinct(RIVAL_CHEST_OPEN_TICKET_CONCEDE_LINES, 'rival:chest_open_ticket_concede');
        }
      } else if (event === 'chest_open_chip') {
        const concedeRate = this.goldChestStreak >= 2 ? 0.85 : 0.65;
        if (Math.random() < concedeRate) {
          return this.pickDistinct(RIVAL_CHEST_OPEN_CHIP_CONCEDE_LINES, 'rival:chest_open_chip_concede');
        }
      }
    }
    const pool = COACH_LINE_POOLS[this.persona][event];
    return this.pickDistinct(pool, `${this.persona}:${event}`);
  }

  private endSpeaking(): void {
    if (this.activeDuckWatchdog !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.activeDuckWatchdog);
      this.activeDuckWatchdog = null;
    }
    this.speakingListener?.(false);
  }

  private ensureVoiceAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (!this.voiceAudio) {
      const audio = new Audio();
      audio.preload = 'auto';
      audio.volume = 0.92;
      const done = (): void => {
        if (this.activeClipSeq !== this.pendingVoiceSeq) return;
        if (!audio.ended && !audio.error) {
          // 排除切源引起的异步 pause 抖动：仅确认当前源真正停止才解除压低
          if (audio.paused && audio.currentTime > 0 && this.activeVoiceUrl && audio.src.endsWith(this.activeVoiceUrl.replace(/^\.\//, ''))) {
            this.endSpeaking();
          }
          return;
        }
        this.endSpeaking();
      };
      audio.addEventListener('ended', done);
      audio.addEventListener('error', done);
      this.voiceAudio = audio;
    }
    return this.voiceAudio;
  }

  private playUrlNow(url: string, seq: number): void {
    if (seq !== this.pendingVoiceSeq || this.disposed || this.muted || !this.voiceEnabled) {
      this.endSpeaking();
      return;
    }
    const audio = this.ensureVoiceAudio();
    if (!audio) {
      this.endSpeaking();
      return;
    }
    try {
      this.activeClipSeq = seq;
      this.activeVoiceUrl = url;
      audio.pause();
      audio.currentTime = 0;
      audio.src = url;
      audio.volume = 0.92;
      this.speakingListener?.(true);
      if (this.activeDuckWatchdog !== null && typeof window !== 'undefined') {
        window.clearTimeout(this.activeDuckWatchdog);
      }
      if (typeof window !== 'undefined') {
        this.activeDuckWatchdog = window.setTimeout(() => this.endSpeaking(), 6000);
      }
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        void p.catch(() => {
          if (seq === this.pendingVoiceSeq) {
            this.endSpeaking();
          }
        });
      }
    } catch {
      if (seq === this.pendingVoiceSeq) {
        this.endSpeaking();
      }
    }
  }

  /**
   * 播放本地预合成的高表现力神经语音 MP3（100% 离线，零外链 CDN，已加载时同步 play() 保留手势上下文）
   */
  private playVoiceClip(text: string): void {
    const seq = ++this.pendingVoiceSeq;
    const cached = getCachedVoiceManifest();
    if (cached) {
      const url = cached.quiz[text];
      if (!url) {
        if (this.voiceAudio) {
          try { this.voiceAudio.pause(); this.voiceAudio.currentTime = 0; } catch {}
        }
        this.endSpeaking();
        return;
      }
      this.playUrlNow(url, seq);
      return;
    }
    void loadVoiceManifest().then((manifest) => {
      if (seq !== this.pendingVoiceSeq || this.disposed || this.muted || !this.voiceEnabled) {
        return;
      }
      const url = manifest?.quiz[text];
      if (!url) {
        this.endSpeaking();
        return;
      }
      this.playUrlNow(url, seq);
    });
  }

  /** 预留接口占位（已切换为本地神经语音 MP3） */
  private playExpressiveBlips(_text: string, _event: CoachLineEvent): void {
    void this.lastSpeechEvent;
  }

  private attachVoicesListener(): void {
    if (this.voicesListenerAttached) return;
    const synth = getSpeechSynth();
    if (!synth) return;
    try {
      this.cachedVoice = selectBestZhVoice(synth);
      if (typeof synth.addEventListener === 'function') {
        synth.addEventListener('voiceschanged', this.onVoicesChanged);
        this.voicesListenerAttached = true;
      }
    } catch {
      // 静默忽略
    }
  }

  private detachVoicesListener(): void {
    if (!this.voicesListenerAttached) return;
    const synth = getSpeechSynth();
    if (synth && typeof synth.removeEventListener === 'function') {
      try {
        synth.removeEventListener('voiceschanged', this.onVoicesChanged);
      } catch {
        // 静默忽略
      }
    }
    this.voicesListenerAttached = false;
  }

  private ensureAudio(): AudioContext | null {
    if (this.disposed) return null;
    if (this.ctx) return this.ctx;
    const AudioCtor = getAudioCtor();
    if (!AudioCtor) return null;
    try {
      const ctx = new AudioCtor();
      const master = ctx.createGain();
      master.gain.value = MASTER_GAIN_CAP;
      master.connect(ctx.destination);

      let bus: AudioNode = master;
      if (typeof ctx.createDynamicsCompressor === 'function') {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -12;
        comp.knee.value = 12;
        comp.ratio.value = 4;
        comp.attack.value = 0.004;
        comp.release.value = 0.12;
        comp.connect(master);
        bus = comp;
      }

      this.ctx = ctx;
      this.masterGain = master;
      this.busNode = bus;
      return ctx;
    } catch {
      return null;
    }
  }

  private readyAudio(): { ctx: AudioContext; now: number } | null {
    if (this.muted || this.disposed) return null;
    const ctx = this.ensureAudio();
    if (!ctx || !this.busNode || !this.masterGain) return null;
    try {
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined);
      }
      if (ctx.state === 'closed') return null;
      return { ctx, now: ctx.currentTime + 0.005 };
    } catch {
      return null;
    }
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer) return this.noiseBuffer;
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.25));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  private playMalletBell(
    ctx: AudioContext,
    freq: number,
    start: number,
    duration: number,
    gain: number,
  ): void {
    this.playTone(ctx, {
      type: 'triangle',
      freq,
      start,
      duration,
      gain,
      attack: 0.006,
      lowpassHz: Math.min(4800, freq * 4.5),
    });
    this.playTone(ctx, {
      type: 'sine',
      freq: freq * 2,
      start,
      duration: duration * 0.56,
      gain: gain * 0.26,
      attack: 0.004,
    });
  }

  private playTone(
    ctx: AudioContext,
    opts: {
      type: OscillatorType;
      freq: number;
      endFreq?: number;
      start: number;
      duration: number;
      gain: number;
      attack: number;
      lowpassHz?: number;
    },
  ): void {
    if (!this.busNode) return;
    try {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = opts.type;

      const endAt = opts.start + Math.max(0.02, opts.duration);
      const peakAt = opts.start + Math.max(0.003, opts.attack);
      const safePeak = Math.max(0.001, Math.min(0.85, opts.gain));

      osc.frequency.setValueAtTime(Math.max(20, opts.freq), opts.start);
      if (opts.endFreq !== undefined) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.endFreq), endAt);
      }

      env.gain.setValueAtTime(0.0001, opts.start);
      env.gain.linearRampToValueAtTime(safePeak, peakAt);
      env.gain.exponentialRampToValueAtTime(0.0001, endAt);

      if (opts.lowpassHz !== undefined) {
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(Math.max(120, opts.lowpassHz), opts.start);
        osc.connect(filter);
        filter.connect(env);
      } else {
        osc.connect(env);
      }

      env.connect(this.busNode);
      osc.start(opts.start);
      osc.stop(endAt + 0.02);
    } catch {
      // 无头环境或精简 AudioContext 模拟对象下静默忽略
    }
  }

  private playNoiseBurst(
    ctx: AudioContext,
    opts: {
      start: number;
      duration: number;
      gain: number;
      filterType: BiquadFilterType;
      frequency: number;
      q: number;
    },
  ): void {
    if (!this.busNode) return;
    try {
      const src = ctx.createBufferSource();
      src.buffer = this.getNoiseBuffer(ctx);

      const filter = ctx.createBiquadFilter();
      filter.type = opts.filterType;
      filter.frequency.setValueAtTime(Math.max(80, opts.frequency), opts.start);
      filter.Q.setValueAtTime(Math.max(0.4, opts.q), opts.start);

      const env = ctx.createGain();
      const endAt = opts.start + Math.max(0.015, opts.duration);
      const safePeak = Math.max(0.001, Math.min(0.85, opts.gain));
      env.gain.setValueAtTime(0.0001, opts.start);
      env.gain.linearRampToValueAtTime(safePeak, opts.start + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, endAt);

      src.connect(filter);
      filter.connect(env);
      env.connect(this.busNode);
      src.start(opts.start);
      src.stop(endAt + 0.015);
    } catch {
      // 无头环境或精简 AudioContext 模拟对象下静默忽略
    }
  }
}
