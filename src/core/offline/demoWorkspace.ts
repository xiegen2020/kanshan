import type {
  ActivityCategory, DraftBriefDTO, DraftFramework, FullDraftDTO, HoldingDTO, McpServerDTO,
  RecordTradeInputDTO, SaveTradePlanInputDTO, SaveTradeReviewInputDTO, WritingRuleDTO,
} from '../../shared/apiTypes.js';
import { DEMO_COMMENT_CARDS, DEMO_DIARY_SEED, DEMO_STOCK_QUOTES, DEMO_STYLE_CARD, buildDemoZhihuQuickHits } from './demoCatalog.js';

export const DEMO_DAY_MS = 86_400_000;

export function demoDay(offset: number, now = Date.now()): string {
  const date = new Date(now);
  date.setDate(date.getDate() + offset);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
}

const draftSpecs: Array<{
  title: string;
  framework: DraftFramework;
  audience: string;
  thesis: string;
  boundary: string;
  counterpoint: string;
  goalAction: string;
  sections: Array<[heading: string, content: string]>;
}> = [
  {
    title: '离开大厂第一年，正面回王小明的三个问题',
    framework: 'viewpoint', audience: '在职业转折中面对家庭压力的人',
    thesis: '先把风险摊在桌上，家里人才有具体的事可以一起讨论。',
    boundary: '这是个人经历，不能替代各家自己的现金流和健康预算。',
    counterpoint: '留在原团队也可能继续积累可迁移的能力。', goalAction: '今晚先把保费、月供和止损日期写在同一张纸上。',
    sections: [
      ['第一次沟通，我们确实吵了架', '王小明问家里怎么同意的[c3]。我爸不是听完我的计划就点头。他第一遍只问医保断了怎么办。第二周我带回三张纸：每月固定支出、医保续缴日期、半年后回去求职的底线。我们先商量清楚哪块钱谁也不能动，后面才聊我想做的事。'],
      ['手里只有半年，我会先试一单', '林深把老人复诊和开学费用排在同一个季度[c6]。按月平均会掩掉高峰，我会先保留那一季的预算，再拿周末做一次能收费的交付。评论里的 12% 只当线索。失访和回流定义还没补齐[c5]，这个数字不能替任何人预测结果。'],
      ['重来一次，我也会认真考虑留下', '留下的人接了没人想做的迁移，把故障复盘写成值班材料[c7]。这和我离开以后练客户沟通一样，都是把组织里的事变成能带走的能力。先问下一年能不能做出一件可展示的事，答案会比职位名称更具体。'],
    ],
  },
  {
    title: '我砍掉桌宠签到后的一个月',
    framework: 'retrospective', audience: '在做陪伴产品或个人工具的小团队',
    thesis: '用用户愿意回来继续的事衡量陪伴，把误打扰写进复盘。',
    boundary: '访谈样本来自桌面端测试，暂时无法外推到其他使用场景。',
    counterpoint: '结构化反馈对习惯养成仍有价值，关键在用户是否主动选择。',
    goalAction: '回看一次用户离开三天后的完整使用过程。',
    sections: [
      ['周一，我回看了那条卸载反馈', '阿柚记录过一位出差归来的用户[c8]。我也遇到类似反馈，最先改的是把逾期红点藏起来，后来发现红点没了，用户仍在猜自己落下了多少进度。周一我们把整个签到入口关掉。'],
      ['第二周，重新跟着用户走一遍', '一位独立开发者从五次屏幕共享里找到了用户真正做的事[c9]。我们照着做，让三位回访者从桌面打开工具。两位只看自己上次存的摘录，一位直接切勿扰。共同记忆里给每张纸条都留了删除入口。'],
      ['月底，我改了复盘表的两列', '复盘交易时区分结果和执行纪律的做法[c10]也适用：一列记用户是否主动回来，一列记应用有没有在不该出声时弹窗。测试只有三人，先用来发现问题。下一轮会邀请连续一周没打开的人。'],
    ],
  },
  {
    title: '功能截图和付费试跑，哪种更能验证首单？',
    framework: 'comparison', audience: '还在验证第一批付费用户的独立开发者',
    thesis: '用截图找到愿意聊的人，用一次真实付费交付验证麻烦是否值得解决。',
    boundary: '案例适用交付成本较低的个人工具，高合规门槛行业需要重新算成本。',
    counterpoint: '具体的功能截图可低成本触及原本找不到的用户。', goalAction: '约一场跟屏观察并记下从邀约到交付的总时长。',
    sections: [
      ['先约定我们要验证什么', '一人公司手记发了两周功能图仍未收到付费，后来问「这个麻烦上周发生了几次」[c9]。我会同时保留浏览量、约聊率与付费率，先看每一步有哪类人走到下一步。'],
      ['截图看触达，试跑看真实成本', '截图可以发给广一些的人，花的时间主要在制作和回复。付费试跑最好只做一次完整交付，记下售前、返工和售后。许编辑建议写出可核验的细节[c11]，这里最值得保留的就是用户从哪个群里找材料、找了多久。'],
      ['没回消息的人也留在表里', '回流比例里常被漏掉的是失联样本[c5]。同理，跟屏案例只能解释愿意见面的人。下轮发完邀约我会记录拒绝和失联，再决定是改邀约渠道、改产品，还是暂时停掉这个方向。'],
    ],
  },
];

export function buildDemoDrafts(): FullDraftDTO[] {
  return draftSpecs.map(({ title, sections: entries, ...fields }, i): FullDraftDTO => {
    const sections = entries.map(([heading, content], index) => ({
      index, heading, content, citations: [...new Set([...content.matchAll(/\[(c\d+)\]/g)].map((match) => match[1]))], violations: [],
    }));
    const citations = new Set(sections.flatMap((section) => section.citations));
    const comments = DEMO_COMMENT_CARDS.filter(({ id }) => citations.has(id));
    const [first, second] = comments;
    const brief: DraftBriefDTO = { ...fields, hasPersonalMaterial: true, privacyTerms: [] };
    return {
      id: `draft-offline-demo-${i + 1}`, title, outline: sections.map(({ heading }) => heading), sections,
      markdown: [`# ${title}`, ...sections.map(({ heading, content }) => `## ${heading}\n\n${content}`)].join('\n\n'),
      violations: [], uncitedSentences: [], brief, styleCard: DEMO_STYLE_CARD,
      materials: comments.map(({ id, author, rawText, likes, score }) => ({ id, cid: id, author, text: rawText ?? '', likes, score })),
      oralAnswers: i === 0 ? { c3: '那顿饭先把医保续缴日期圈出来了。' } : {},
      viewpointCards: comments.map(({ id, author, gist, quote }) => ({ cid: id, author, stance: gist, coreArgument: quote, quote })),
      conflicts: [{
        topic: ['离开前需要怎样的安全垫', '怎样衡量用户愿意回来', '首单之外怎样判断样本'][i],
        sideA: { cid: first.id, view: first.gist },
        sideB: { cid: second.id, view: second.gist },
        tension: fields.counterpoint,
      }],
      review: {
        decision: 'pass', averageScore: 8.8,
        scores: { accuracy: 9, viewpoint: 9 - i * 0.5, usefulness: 9, voice: 8.5 + i * 0.5, readability: 8.5 },
        blockers: [], suggestions: ['补一张带日期的原始记录，并保留样本边界。'], aiStyleHints: [],
        privacyAlerts: [], revisedSectionIndexes: [], source: 'heuristic',
      },
    };
  });
}

export function demoWritingRules(now: number): WritingRuleDTO[] {
  const rules: Array<[string, string, WritingRuleDTO['scope']]> = [
    ['no_ai_cliche', '删掉「总而言之」「不可否认」「赋能」等模板腔。', 'global'],
    ['reader_anchor', '开头直接接住一条具体读者追问。', 'viewpoint'],
    ['verify_numbers', '数字旁标明口径、分母和观察期。', 'global'],
    ['keep_mistakes', '复盘留下一次走弯路的决定及当时的证据。', 'retrospective'],
    ['same_dimension', '在同一时间和成本口径下比较选项。', 'comparison'],
  ];
  return rules.map(([key, rule, scope], index) => ({
    id: `demo-rule-${key}`, key, rule, scope, count: index < 3 ? 4 : 2,
    confirmed: index < 3, hard: index < 3, confidence: index < 3 ? 0.95 : 0.64, lastSeenAt: now - index * DEMO_DAY_MS,
  }));
}

export const DEMO_DIARIES = [
  DEMO_DIARY_SEED,
  { content: '雨下了一下午，我从编辑的屏幕里捞出一手例子。关灯前看山把一条「上周发生了几次」收进素材篮。', mood: 'reading', comicTitle: '雨天的三个聊天群', panels: ['翻出旧群里的原话', '和编辑共享屏幕', '数清上周交过几次稿', '把原话夹进素材篮'] },
  { content: '盘中有一笔委托差点追上去，最后把手从鼠标上拿开了。收盘不记赚亏，先记为什么没有点确认。', mood: 'thinking', comicTitle: '没点下去的那一单', panels: ['把触发价写在便签上', '群里有人喊来不及了', '放下鼠标去倒杯水', '收盘给纪律单独打分'] },
  { content: '半夜把签到入口删掉。昨天出差的人回来，捡起了一张上次读到一半的纸条。桌角安静了很多。', mood: 'celebrating', comicTitle: '给桌角腾个空位', panels: ['拆掉签到计数牌', '擦干净桌角', '把书签留在原页', '热牛奶暖一暖爪子'] },
];

export const DEMO_DREAMS = [
  { path: 'dreams/dream-book-ice.png', caption: '昨晚刘看山梦见自己变成一本厚书，翻到最后一页，纸上只有一块正在融化的冰。', prompt: '雪原上的发光书页与融冰' },
  { path: 'dreams/dream-silver-cod.png', caption: '一条挂在云上的银色鳕鱼，游过留声机时掉下几颗音符。', prompt: '暮云、银鳕鱼与留声机' },
  { path: 'dreams/dream-paper-boats.png', caption: '短尾巴撑成降落伞，刘看山飘过一片安静的纸船海。', prompt: '夜蓝海面漂着一排纸船' },
];

export const DEMO_HOLDINGS: HoldingDTO[] = [
  { symbol: 'sh600519', name: '贵州茅台', shares: 60, cost: 1520 },
  { symbol: 'sz300750', name: '宁德时代', shares: 140, cost: 259.43 },
  { symbol: 'hk00700', name: '腾讯控股', shares: 200, cost: 392 },
  { symbol: 'sz002594', name: '比亚迪', shares: 70, cost: 289.89 },
  { symbol: 'sh510300', name: '沪深300ETF', shares: 1800, cost: 3.94 },
];

export const DEMO_CASH = 68_500;

export function demoPrices(now: number) {
  const moves = [-2.8, -1.7, -1.9, -2.5, -0.8, -1.3, 0.6, 0.9, -0.4, -0.9, 0.2, 1.2, 0, 0];
  return Object.values(DEMO_STOCK_QUOTES).flatMap((quote, symbolIndex) =>
    moves.map((move, index) => ({
      symbol: quote.symbol, day: demoDay(index - 13, now),
      price: index === 13 ? quote.price : index === 12 ? quote.prevClose
        : Number((quote.prevClose * (1 + (move + Math.sin(index + symbolIndex) * 0.8) / 100)).toFixed(2)),
      source: 'manual' as const,
    })),
  );
}

function demoTrades(now: number): Array<Required<RecordTradeInputDTO>> {
  const trades: Array<[number, number, RecordTradeInputDTO['side'], number, number, number, string, string]> = [
    [-13, 2, 'buy', 392, 300, 38, '冷静', '按周补齐观察仓，记录回购披露日期'],
    [-12, 0, 'buy', 1520, 100, 45, '冷静', '照盘前清单分批建仓'],
    [-11, 4, 'buy', 3.94, 2400, 5, '克制', '用指数减轻个股集中度'],
    [-10, 3, 'buy', 286, 90, 12, '果断', '触及计划价格，只成交原定数量'],
    [-9, 1, 'buy', 262, 100, 15, '追高', '群里发了涨幅截图，略过了触发价'],
    [-8, 1, 'buy', 258, 90, 13, '焦虑', '急于摊薄成本，事前没写理由'],
    [-7, 3, 'buy', 294, 40, 8, '追高', '临时加了一笔观察仓'],
    [-6, 4, 'sell', 4.04, 600, 5, '克制', '调回指数仓位上限'],
    [-5, 3, 'sell', 281, 60, 10, '焦虑', '跌势中主动减量，偏离原计划'],
    [-4, 0, 'sell', 1550, 40, 27, '果断', '触发第一档减量'],
    [-3, 2, 'sell', 416, 100, 18, '克制', '按约定兑现三分之一'],
    [-1, 1, 'sell', 249, 50, 11, '冷静', '触发回撤观察线后执行减量'],
  ];
  return trades.map(([offset, asset, side, price, qty, fee, mood, reason]) => ({
    symbol: DEMO_HOLDINGS[asset].symbol, name: DEMO_HOLDINGS[asset].name, date: demoDay(offset, now),
    side, price, qty, fee, mood, reason,
  }));
}

function demoTradeReviews(now: number): Array<Required<SaveTradeReviewInputDTO>> {
  return [
    { day: demoDay(-1, now), marketView: '成长分化，盘中一度急跌。', operations: '宁德时代触线减量，收盘前未追回。', positions: '指数仓位照常留存。', summary: '亏损成交也可以符合纪律。', satisfaction: 4, mood: '冷静', tags: ['执行计划'], symbols: ['sz300750'] },
    { day: demoDay(-3, now), marketView: '科技股缩量反弹。', operations: '腾讯到预写的分段兑现区间。', positions: '保留原底仓的三分之二。', summary: '交易理由和成交单对上了。', satisfaction: 5, mood: '克制', tags: ['分批'], symbols: ['hk00700'] },
    { day: demoDay(-5, now), marketView: '汽车板块尾盘回撤。', operations: '聊天群放大了紧张感，临时减量。', positions: '比亚迪剩 70 股，次日先观察。', summary: '下次委托前等两分钟再读计划。', satisfaction: 2, mood: '焦虑', tags: ['情绪单'], symbols: ['sz002594'] },
    { day: demoDay(-9, now), marketView: '成长板块开盘拉升。', operations: '错过预定价位后临时追入。', positions: '新仓只记事实，明日再按规则评估。', summary: '保留那张群聊截屏，讲清楚为什么会追。', satisfaction: 2, mood: '追高', tags: ['复盘'], symbols: ['sz300750'] },
  ];
}

const DEMO_TRADE_PLANS: Array<Required<SaveTradePlanInputDTO>> = [
  { symbol: 'sz300750', name: '宁德时代', direction: 'sell', triggerPrice: 245, stopPrice: 242, targetPosition: 50, reason: '观察线触发后按预写数量减量。', status: 'active' },
  { symbol: 'hk00700', name: '腾讯控股', direction: 'sell', triggerPrice: 416, stopPrice: 403, targetPosition: 100, reason: '第一档兑现已记录在成交单。', status: 'executed' },
  { symbol: 'sh510300', name: '沪深300ETF', direction: 'buy', triggerPrice: 3.97, stopPrice: 3.82, targetPosition: 500, reason: '先核对组合风险，暂存草案。', status: 'draft' },
];

export function demoLedgerSeed(now: number) {
  return {
    cash: DEMO_CASH,
    txs: demoTrades(now).map((trade, index) => ({
      ...trade, id: 101 + index, pnl: 0, createdAt: new Date(trade.date + 'T15:00:00').getTime(),
    })),
    reviews: demoTradeReviews(now).map((review, index) => ({
      ...review, id: 201 + index, updatedAt: new Date(review.day + 'T18:00:00').getTime(),
    })),
    plans: DEMO_TRADE_PLANS.map((plan, index) => ({
      ...plan, id: 301 + index, day: demoDay(-index, now), updatedAt: now - index * DEMO_DAY_MS,
    })),
    prices: demoPrices(now),
  };
}

export function demoClips(now: number) {
  return ([
    ['离开大厂 家庭沟通', 'Chrome', '王小明的担心可以当首段追问', '家庭沟通'],
    ['AI 伴侣 好感度 记忆', 'VS Code', '可删纸条替代签到红点', '桌宠设计'],
    ['失访 回流率 12%', 'Obsidian', '保留分母和观察期', '样本口径'],
    ['长文 去 AI 味', '微信读书', '例句从自己的账本找', '写作'],
    ['独立开发 冷启动 首单', 'Chrome', '补上跟屏录音和交付工时', '产品'],
    ['散户 追高 情绪复盘', 'Obsidian', '用两列区分纪律和盈亏', '复盘'],
  ] as const).map(([query, sourceApp, note, tag], index) => ({
    query, sourceApp, note, tags: [tag], pinned: index === 0,
    zhihuSnapshot: buildDemoZhihuQuickHits(query, 3), now: now - index * DEMO_DAY_MS - 2700_000,
  }));
}

export const DEMO_MCP_SERVERS: McpServerDTO[] = [
  { name: '知乎索引 · 只读演示', transport: 'stdio', enabled: false, readOnly: true, connected: false, tools: ['zhihu_search', 'hot_topics'] },
  { name: '模拟账本 · 只读演示', transport: 'stdio', enabled: false, readOnly: true, connected: false, tools: ['ledger_snapshot', 'trade_review'] },
];

export const DEMO_SKILL_NAMES = ['zhihu-hot-gap', 'reply-coach', 'zhihu-draft', 'stock-watch'] as const;

export function demoActivity(now: number) {
  const examples: Array<[ActivityCategory, string, string]> = [
    ['chat', 'turn_done', '回听王小明的追问'],
    ['writing', 'draft_generate', '给草稿加一条反方引用'],
    ['search', 'zhihu_search', '划词查了半年缓冲期'],
    ['companion', 'memory_add', '桌边存了一张纸条'],
    ['stock', 'trade_review', '收盘后核对成交纪律'],
  ];
  return Array.from({ length: 89 }, (_, i) => {
    const offset = i + 1;
    const date = demoDay(-offset, now);
    if (offset % 7 === 0 || offset % 11 === 0) return [];
    return Array.from({ length: 1 + (offset * 13) % 9 }, (_, event) => {
      const [category, action, label] = examples[(offset + event * 2) % examples.length];
      return { ts: new Date(`${date}T18:00:00`).getTime() + event * 600_000, date, category, action, label, refKey: `demo-activity:${date}:${event}` };
    });
  }).flat();
}
