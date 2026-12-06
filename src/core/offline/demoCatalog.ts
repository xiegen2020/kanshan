import type {
  CommentCardDTO,
  DraftFramework,
  HotTopicCardDTO,
  MemoryDTO,
  StockQuoteDTO,
  StyleCardDTO,
  ZhihuMeOverviewDTO,
  ZhihuQuestionAnswerDTO,
  ZhihuQuestionRecDTO,
  ZhihuQuickHitDTO,
  ZhihuSearchItemDTO,
  ZhihuZhidaAnswerDTO,
} from '../../shared/apiTypes.js';

export const DEMO_COMIC_REL_PATH = 'demo/diary-comic-sample.jpg';

export const DEMO_RAW_COMMENTS = [
  {
    id: 'c3',
    author: '王小明',
    text: '因为你说的这个我也试过，但是结果完全相反。我在 2021 年辞职的时候，家里人是反对的，我妈摔了一个碗。所以我现在特别想问：你当时家里是怎么同意的？是不是也吵了一架？如果有机会重来你还会这么选吗？当时我爸妈整整一个月没跟我说话，那种沉默比吵架难受得多。',
    likes: 88,
    ts: 1733000200000,
  },
  {
    id: 'c5',
    author: '数据党',
    text: '我举个数据：同类样本里只有 12% 的人在第一年回到原行业。能不能展开讲讲样本怎么选？我整理过前同事去向，最难找的是退群和没更新履历的人。光拿仍在发帖的人当分母，分子就算得再准也会偏。最好把失访人数和回流定义一起列出来。',
    likes: 42,
    ts: 1733000400000,
  },
  {
    id: 'c6',
    author: '在深圳改方案的林深',
    text: '如果当初手里只够撑六个月现金流，你是会先副业试水还是直接辞职？我做预算时把奖金也算进去了，后来发现奖金到账前房贷已经扣了两次。医保转接、家里老人复诊和孩子开学都在同一个季度，想知道你有没有给这些不按月发生的开支留一笔钱。',
    likes: 64,
    ts: 1733000500000,
  },
  {
    id: 'c7',
    author: '前后端都写过',
    text: '我留在原团队三年了，看着当年离职的同事里一半混得更好、一半又投回简历。留下来的人也有一套解法：我接了没人想做的迁移项目，顺手把故障复盘写成培训材料。新同事拿着它能独立值班以后，我才发现自己在原岗位也练到了能带走的东西。',
    likes: 51,
    ts: 1733000600000,
  },
  { id: 'c8', author: '桌角做产品的阿柚', text: '上个版本我给桌宠做了七天连续签到。第三天有用户出差，回来发现亲密度掉了两级，直接把应用卸了。那个反馈我一直留着。后来把签到表换成一张可以撕掉的共同记忆纸条，用户隔两周回来，它也只是说一句「上次那本书还没聊完」。', likes: 73, ts: 1733000700000 },
  { id: 'c9', author: '一人公司手记', text: '我给自己的软件发了两周功能截图，一个付费用户都没有。第三周去跟五个编辑共享屏幕，才看见他们每次交稿前都要从三个聊天群里捞引用。有人愿意直接付四十块钱让我把这一步做掉。我现在问的是这个麻烦上周发生了几次，已经不问你愿不愿意试试了。', likes: 53, ts: 1733000800000 },
  { id: 'c10', author: '收盘后去跑步', text: '我以前收盘只写赚亏。后来把下单前的十秒也记下来，才看出那笔追高的理由其实是群里一句「要来不及了」。更讽刺的是它刚好赚了钱，差点强化了坏习惯。现在我的复盘有两列，一列写盈亏，一列写有没有照着盘前计划做。', likes: 47, ts: 1733000900000 },
  { id: 'c11', author: '拿红笔的许编辑', text: '有篇稿子读着像 AI，我改了三遍形容词都没用。最后作者翻出一条读者留言和一页写得乱七八糟的账本，把第一段换成「周三晚上我又把那笔钱算了一遍」。整篇才有了说话的人。可我也见过为了去 AI 味编造细节的稿，写不确定比补假细节强得多。', likes: 66, ts: 1733001000000 },
] as const;

export const DEMO_COMMENT_CARDS: CommentCardDTO[] = [
  {
    id: 'c3',
    author: '王小明',
    chars: 126,
    gist: '分享了 2021 年辞职遭父母反对的经历，追问当时如何和家人达成和解。',
    quote: '你当时家里是怎么同意的？是不是也吵了一架？如果有机会重来你还会这么选吗？',
    rawText: DEMO_RAW_COMMENTS[0].text,
    likes: 88,
    score: 94,
  },
  {
    id: 'c6',
    author: '在深圳改方案的林深',
    chars: DEMO_RAW_COMMENTS[2].text.length,
    gist: '指出房贷与现金流限制了试错空间，追问只有半年储备时如何选路径。',
    quote: '如果当初手里只够撑六个月现金流，你是会先副业试水还是直接辞职？',
    rawText: DEMO_RAW_COMMENTS[2].text,
    likes: 64,
    score: 86,
  },
  {
    id: 'c5',
    author: '数据党',
    chars: DEMO_RAW_COMMENTS[1].text.length,
    gist: '用 12% 回流样本质疑幸存者偏差，要求展开说明样本筛选口径。',
    quote: '同类样本里只有 12% 的人在第一年回到原行业。能不能展开讲讲样本怎么选？',
    rawText: DEMO_RAW_COMMENTS[1].text,
    likes: 42,
    score: 82,
  },
  {
    id: 'c7',
    author: '前后端都写过',
    chars: DEMO_RAW_COMMENTS[3].text.length,
    gist: '从留任者视角补充反方观察，指出留下来熬过枯燥期同样有独立解法。',
    quote: '留下来的人也有一套解法：我接了没人想做的迁移项目，顺手把故障复盘写成培训材料。',
    rawText: DEMO_RAW_COMMENTS[3].text,
    likes: 51,
    score: 79,
  },
  ...DEMO_RAW_COMMENTS.slice(4).map((comment, index) => {
    const details = ([
      ['解释为何用可删记忆替代签到与亲密度。', '后来把签到表换成一张可以撕掉的共同记忆纸条', 83],
      ['复盘从功能截图转向现场观察后拿到首单的过程。', '这个麻烦上周发生了几次', 81],
      ['用盈亏和执行纪律两列区分运气与决策。', '它刚好赚了钱，差点强化了坏习惯。', 80],
      ['建议用可核验的细节去掉套话，并写明未知。', '写不确定比补假细节强得多。', 84],
    ] as const)[index];
    return { id: comment.id, author: comment.author, chars: comment.text.length, gist: details[0], quote: details[1], rawText: comment.text, likes: comment.likes, score: details[2] };
  }),
];

export const DEMO_HOT_TOPICS: HotTopicCardDTO[] = [
  {
    title: '为什么越来越多人选择在 35 岁前离开大厂',
    url: 'https://www.zhihu.com/question/660100001',
    summary: '多位前大厂员工与留任工程师围绕职业护城河、现金流缓冲和家庭沟通展开讨论。',
    why: '三个高赞回答都在今天更新，且都提到「不是为了逃离，而是换一套能自己定价的技能」',
    consensus: '钱不是唯一变量，真正拉大差距的是「有没有提前搭好退路」',
    gap: '高赞大多在写离开后的自由，缺少「留下来的人怎么自救」和「家人反对怎么沟通」的真实细节',
    angles: [
      '从留下来的人视角写：三年没跳槽，怎么把大厂资源用成自己的跳板',
      '算一笔真实的账：6 个月现金流 vs 18 个月现金流，决策动作完全不同',
      '正面回王小明：当初家里反对摔碗之后，怎样用阶段性里程碑让父母放心',
    ],
    source: 'demo',
    searchRefs: [
      {
        title: '离开大厂第三年，我把收入曲线和踩过的坑摊开算了一次',
        author: '陈屿',
        url: 'https://www.zhihu.com/question/660100001/answer/1001',
        votes: 3420,
      },
      {
        title: '那些没在 35 岁离开的人，后来在组织里找到了什么位置？',
        author: '林知夏',
        url: 'https://www.zhihu.com/question/660100001/answer/1002',
        votes: 1890,
      },
    ],
  },
  {
    title: '桌面 AI 伴侣怎样才能不做成「换皮聊天框」？',
    url: 'https://www.zhihu.com/question/660100002',
    summary: '讨论 AI 桌宠从工具调用、打扰节律到共同记忆的设计分水岭。',
    why: '近期多款开源桌宠和语音 Agent 走红，用户开始厌倦弹窗打扰和数值打卡',
    consensus: '高频弹窗只会让人卸载，真正的陪伴是「平时安静、需要时记得你上次说到哪」',
    gap: '缺少把「社区真实互动」接进桌面陪伴的案例，多数还停留在本地陪聊',
    angles: [
      '为什么「不催你打卡、允许它忘事」反而比完美记忆更像活的伙伴',
      '从知乎评论区到文章草稿：怎样让 AI 只帮你整理真人的追问，不替你胡编观点',
      '比较专注期间的误报次数与用户主动唤醒率，衡量勿扰到底有没有用',
    ],
    source: 'demo',
    searchRefs: [
      {
        title: '做了一年 AI 伴侣产品，最后砍掉了全部好感度进度条',
        author: '周明远',
        url: 'https://www.zhihu.com/question/660100002/answer/2001',
        votes: 2150,
      },
    ],
  },
];

const EXTRA_SEARCH: ZhihuSearchItemDTO[] = [
  { title: '留在大厂的第三年，我接下没人想做的迁移', author: '林知夏', votes: 1890, comments: 99, excerpt: '三个月重写值班说明，五个人能独立排查。我用故障材料练习把组织经验变成可迁移技能。', url: 'https://www.zhihu.com/question/660100001/answer/1002', contentType: 'answer' },
  { title: '做了一年 AI 伴侣，最后砍掉全部好感度进度条', author: '周明远', votes: 2150, comments: 135, excerpt: '出差归来亲密度掉两级的那条反馈，促使我们把日常留在可删的共同记忆里。', url: 'https://www.zhihu.com/question/660100002/answer/2001', contentType: 'answer' },
  { title: '独立开发冷启动，我从五次共享屏幕拿到首单', author: '一人公司手记', votes: 971, comments: 87, excerpt: '把访谈从愿不愿意付费改成上周怎么做，再用付费试跑验证重复工作。', url: 'https://www.zhihu.com/question/660100005/answer/5001', contentType: 'answer' },
  { title: '首个付费用户以后，我怎样算获客时间这笔账', author: '赵小北', votes: 708, comments: 41, excerpt: '七次约聊共九小时。把售前、交付和售后分开计时后，才知道哪条渠道值得复用。', url: 'https://zhuanlan.zhihu.com/p/700100005', contentType: 'article' },
  { title: '一笔盈利的追高单，隔天为什么还要复盘', author: '收盘后去跑步', votes: 886, comments: 74, excerpt: '拆成下单前触发条件、实际成交与盘后结果三列，避免让随机盈利奖励破坏纪律。', url: 'https://www.zhihu.com/question/660100003/answer/3002', contentType: 'answer' },
  { title: '去 AI 味编辑实录，删掉首段之后我保留了什么', author: '许编辑', votes: 1238, comments: 101, excerpt: '把账本原句和读者追问放回首段，注明哪些感受属于作者，哪些只出现于一个样本。', url: 'https://www.zhihu.com/question/660100004/answer/4002', contentType: 'answer' },
  { title: '统计离职回流率时，失联的人应该放进分母吗', author: '做调查的阿宁', votes: 634, comments: 58, excerpt: '除了披露 12% 回流，还应报告观察窗口、失访比例以及把失访计入后的上下界。', url: 'https://www.zhihu.com/question/660100001/answer/1010', contentType: 'answer' },
];

DEMO_HOT_TOPICS.push(
  {
    title: '散户的情绪复盘要怎么做才有用？', url: 'https://www.zhihu.com/question/660100003',
    summary: '用成交前的理由、FIFO 成本和收盘记录还原一笔交易。',
    why: '日内波动让群聊里的盈利截图再次占满时间线，几位答主开始晒完整的复盘表。',
    consensus: '盘前写下触发条件，盘后分开给执行纪律和盈亏打分。',
    gap: '样本多来自赚过钱的人，极少记录没下单的一天或一次纪律良好的亏损。',
    angles: ['把一笔盈利的追高单和一笔守规则的亏损单并排', '把下单前十秒记下来，一周后按情绪归类', '把空仓日纳入日记，检查注意力成本'],
    source: 'demo', searchRefs: [EXTRA_SEARCH[4]],
  },
  {
    title: '知乎长文里的 AI 味从哪一句开始？', url: 'https://www.zhihu.com/question/660100004',
    summary: '作者和编辑分享了从真实读者提问出发的逐段校对方法。',
    why: '同一篇稿的原文和改稿被公开对读，读者指出删除套话后仍能读到证据空缺。',
    consensus: '读者在意的是事实、声音和边界能否对上，单纯更换词汇帮助有限。',
    gap: '少见到作者保留未知和修订错误事实的例子。',
    angles: ['展示一段改稿前后各删了哪一句', '给没有一手材料的论断加一条核验注', '用一条读者追问测首段有没有兑现标题'],
    source: 'demo', searchRefs: [EXTRA_SEARCH[5]],
  },
  {
    title: '独立开发冷启动，第一笔钱应该怎么验证？', url: 'https://www.zhihu.com/question/660100005',
    summary: '对照批量发功能帖和逐个观察真实工作流两条获客路径。',
    why: '有人公开了浏览量很高却零付费的两周日志，也有人公开了五场访谈的交付记录。',
    consensus: '反复出现的具体麻烦和一次真实付费，比点赞更能校准需求。',
    gap: '晒首单的帖子少算售后时间，不能据此推断长期获客成本。',
    angles: ['公开从邀约到交付的逐小时账单', '把拒绝付费的人也写进样本', '比较预售和代做一次的证据价值'],
    source: 'demo', searchRefs: [EXTRA_SEARCH[2], EXTRA_SEARCH[3]],
  },
);

export const DEMO_ZHIHU_SEARCH_POOL: ZhihuSearchItemDTO[] = [
  {
    title: '为什么越来越多人选择在 35 岁前离开大厂？真实样本复盘',
    author: '陈屿',
    votes: 3420,
    comments: 418,
    excerpt: '多数人误以为离开是因为抗压差，实际上真正推着人走的是「边际成长停滞」和家庭节奏错位。提前 12 个月做副业验证和现金流隔离的人，回流率低得多。',
    url: 'https://www.zhihu.com/question/660100001/answer/1001',
    contentType: 'answer',
  },
  {
    title: '辞职时父母强烈反对怎么办？一份不靠吵架的沟通清单',
    author: '温澜',
    votes: 1640,
    comments: 295,
    excerpt: '父母反对的从来不是你的理想，而是他们看不见你的安全垫。把存款数、医保续缴方案和 6 个月止损线摊在桌上，比讲一万句大道理管用。',
    url: 'https://www.zhihu.com/question/660100001/answer/1008',
    contentType: 'answer',
  },
  {
    title: 'AI Agent 记忆系统实践：为什么「遗忘」比「全记住」更难做',
    author: '沈砚',
    votes: 2290,
    comments: 184,
    excerpt: '真正好用的个人记忆要区分事实、承诺和禁忌边界：允许用户一句「别提了」把话题静音，同时让琐碎细节按时间衰减，才能长期不烦人。',
    url: 'https://www.zhihu.com/question/660100002/answer/2009',
    contentType: 'article',
  },
  {
    title: '散户复盘最容易忽略的一件事：记录「下单那一刻的情绪」',
    author: '陆停云',
    votes: 1380,
    comments: 162,
    excerpt: '把每笔成交拆成 FIFO 成本和情绪标签之后才发现，亏钱最多的不是判断错基本面，而是盘中追高和破位舍不得止损那两次冲动单。',
    url: 'https://www.zhihu.com/question/660100003/answer/3001',
    contentType: 'article',
  },
  {
    title: '写知乎长文怎么去掉「AI 味」？三条可以立刻自查的红线',
    author: '知乎创作笔记',
    votes: 2870,
    comments: 230,
    excerpt: '第一删掉「总而言之/综上所述/不可否认」这类腔调词；第二每段必须挂住真实读者问题或一手经历；第三宁可留一个没想透的边界，也别给万能鸡汤。',
    url: 'https://www.zhihu.com/question/660100004/answer/4001',
    contentType: 'article',
  },
  ...EXTRA_SEARCH,
];

export const DEMO_QUESTIONS: ZhihuQuestionRecDTO[] = [
  { title: '35 岁前离开大厂的人，三年后最真实的感受是什么？', url: 'https://www.zhihu.com/question/660100001' },
  { title: '桌面 AI 伴侣产品怎么做才能让人愿意长期留在屏幕上？', url: 'https://www.zhihu.com/question/660100002' },
  { title: '普通创作者如何从评论区挖掘出下一篇高赞文章选题？', url: 'https://www.zhihu.com/question/660100004' },
  { title: '个人投资复盘有哪些比盯盘更有效的日常习惯？', url: 'https://www.zhihu.com/question/660100003' },
  { title: '独立开发者如何找到第一个真正愿意付钱的用户？', url: 'https://www.zhihu.com/question/660100005' },
  { title: '半年现金流和家庭开支应当怎么一起算？', url: 'https://www.zhihu.com/question/660100006' },
  { title: '如何设计一款允许用户主动遗忘的 AI 伴侣？', url: 'https://www.zhihu.com/question/660100007' },
  { title: '怎样用访谈里的失访记录校正个人经验？', url: 'https://www.zhihu.com/question/660100008' },
];

export const DEMO_ME_OVERVIEW: ZhihuMeOverviewDTO = {
  stats: {
    viewCount: 128400,
    likeCount: 3860,
    upvoteCount: 3120,
    commentCount: 246,
    publishCount: 18,
    followerCount: 1420,
    answerCount: 12,
    articleCount: 6,
  },
  favorites: [
    {
      contentType: 'article',
      title: 'AI Agent 记忆系统实践：为什么「遗忘」比「全记住」更难做',
      url: 'https://www.zhihu.com/question/660100002/answer/2009',
      summary: '区分事实、承诺和禁忌边界，让 AI 记忆既克制又可控。',
      authorName: '沈砚',
      likeCount: 2290,
      commentCount: 184,
      favoriteCount: 940,
      favlistTitle: '产品与 AI 设计',
    },
    {
      contentType: 'answer',
      title: '辞职时父母强烈反对怎么办？一份不靠吵架的沟通清单',
      url: 'https://www.zhihu.com/question/660100001/answer/1008',
      summary: '用存款数、医保续缴和 6 个月止损线代替情绪对抗。',
      authorName: '温澜',
      likeCount: 1640,
      commentCount: 295,
      favoriteCount: 780,
      favlistTitle: '写作素材灵感',
    },
    ...[EXTRA_SEARCH[0], EXTRA_SEARCH[2], EXTRA_SEARCH[4], EXTRA_SEARCH[5]].map((item) => ({
      contentType: item.contentType, title: item.title, url: item.url, summary: item.excerpt,
      authorName: item.author, likeCount: item.votes, commentCount: item.comments,
      favoriteCount: Math.floor(item.votes / 3), favlistTitle: '值得回看的原始材料',
    })),
  ],
  contents: [
    {
      contentType: 'article',
      title: '离开大厂第一年，我把最难回答的三个问题写了下来',
      url: 'https://zhuanlan.zhihu.com/p/700100001',
      likeCount: 860,
      commentCount: 92,
      summary: '从现金流底线、家庭沟通到留任者视角，拆解真实的职业转折。',
    },
    {
      contentType: 'answer',
      title: '为什么我给自己的桌面 AI 砍掉了全部养成数值？',
      url: 'https://www.zhihu.com/question/660100002/answer/2099',
      likeCount: 412,
      commentCount: 38,
      summary: '关系靠共同经历，不靠好感度进度条。',
    },
    ...[
      ['首单之后，我重算了独立开发的一周工时', '把访谈、改稿和售后三种时长摊在同一张表上。', 331, 23],
      ['我如何复盘那笔赚钱的追高单', '保留当时的成交理由，对照盘前写下的计划。', 248, 31],
      ['知乎长文逐段改稿，我留下了三句笨拙的话', '展示一条原始评论怎样改变首段的写法。', 503, 52],
      ['小样本访谈里，我是怎么数那些没回消息的人', '列出失访数，再重新估计离职回流区间。', 117, 14],
    ].map(([title, summary, likeCount, commentCount], i) => ({
      contentType: 'article' as const, title: String(title), summary: String(summary),
      url: `https://zhuanlan.zhihu.com/p/70010001${i}`, likeCount: Number(likeCount), commentCount: Number(commentCount),
    })),
  ],
};

export const DEMO_STOCK_QUOTES: Record<string, StockQuoteDTO> = {
  sz002594: { symbol: 'sz002594', name: '比亚迪', price: 288.4, prevClose: 291.6, change: -3.2, changePct: -1.1, direction: 'down', updatedAt: Date.now() },
  sh600519: {
    symbol: 'sh600519',
    name: '贵州茅台',
    price: 1568.5,
    prevClose: 1545.0,
    change: 23.5,
    changePct: 1.52,
    direction: 'up',
    updatedAt: Date.now(),
  },
  sz300750: {
    symbol: 'sz300750',
    name: '宁德时代',
    price: 254.8,
    prevClose: 263.4,
    change: -8.6,
    changePct: -3.26,
    direction: 'down',
    updatedAt: Date.now(),
  },
  hk00700: {
    symbol: 'hk00700',
    name: '腾讯控股',
    price: 418.6,
    prevClose: 412.2,
    change: 6.4,
    changePct: 1.55,
    direction: 'up',
    updatedAt: Date.now(),
  },
  sh510300: {
    symbol: 'sh510300',
    name: '沪深300ETF',
    price: 4.12,
    prevClose: 4.09,
    change: 0.03,
    changePct: 0.73,
    direction: 'up',
    updatedAt: Date.now(),
  },
};

export const DEMO_STYLE_CARD: StyleCardDTO = {
  pov: '第一人称克制叙述（少喊口号，多写具体细节和数字）',
  sentenceStyle: '短句为主，长短交错，结论先行',
  opener: '先复述一个真实读者的具体问题，再给出正面回答和适用边界',
  signatureWords: ['说实话', '退一步看', '先把账算清', '边界在于'],
  toneNote: '像和熟悉的朋友坐在桌边聊实话，不端架子，不用「总而言之」「不可否认」等 AI 腔。',
  rawSummary: '克制、具体、重证据、明确写出适用边界。',
};

export const DEMO_MEMORIES_SEED: Array<Pick<MemoryDTO, 'kind' | 'subject' | 'content' | 'importance' | 'pinned' | 'dueAt'>> = [
  {
    kind: 'fact' as const,
    subject: '写作方向',
    content: '最近在写一篇回应知乎评论区关于「离开大厂与家庭沟通」的长文草稿。',
    importance: 4,
    pinned: true,
    dueAt: null,
  },
  {
    kind: 'promise' as const,
    subject: '回王小明评论',
    content: '答应在今晚把王小明问的「怎么跟父母沟通离职」补进草稿第一节。',
    importance: 5,
    pinned: true,
    dueAt: Date.now() + 3 * 3600_000,
  },
  {
    kind: 'preference' as const,
    subject: '写作禁忌',
    content: '文章里不喜欢出现「总而言之、不可否认、赋能」这类模板词，偏好口语化短句。',
    importance: 4,
    pinned: false,
    dueAt: null,
  },
  {
    kind: 'event' as const,
    subject: '黑客松冲刺',
    content: '正在打磨知乎黑客松 S3 陪伴赛道作品「刘看山桌面伴侣」的离线演示版。',
    importance: 4,
    pinned: false,
    dueAt: null,
  },
  {
    kind: 'boundary' as const,
    subject: '深夜焦虑话题',
    content: '晚上十一点之后不聊短期股价涨跌和职场内卷焦虑，先提醒休息。',
    importance: 5,
    pinned: false,
    dueAt: null,
  },
  { kind: 'fact', subject: '账本口径', content: '模拟账户按 FIFO 记成本，港股演示价格直接用记账单位，复盘时先看纪律再看盈亏。', importance: 4, pinned: false, dueAt: null },
  { kind: 'event', subject: '第一次共享屏幕访谈', content: '周三和一位编辑连线，发现她每次交稿都要从三个微信群捞引用，记下这个冷启动案例。', importance: 3, pinned: false, dueAt: null },
  { kind: 'event', subject: '迁移项目里的培训材料', content: '读到留任工程师把故障笔记改成新人值班手册，打算把这个案例写进反方一节。', importance: 3, pinned: false, dueAt: null },
  { kind: 'promise', subject: '核对回流样本口径', content: '问清 12% 的观察窗口、分母和失访人数，再决定是否保留这个数字。', importance: 5, pinned: true, dueAt: Date.now() + 26 * 3600_000 },
  { kind: 'promise', subject: '周末回看测试录屏', content: '抽 20 分钟看首次使用录屏，统计用户从划词找到素材篮走了几步。', importance: 4, pinned: false, dueAt: Date.now() + 72 * 3600_000 },
  { kind: 'preference', subject: '提醒时间', content: '午饭后适合聊写作，连续输入时先把提醒留在桌边，等停下来再说。', importance: 3, pinned: false, dueAt: null },
  { kind: 'boundary', subject: '家庭材料匿名', content: '导出或跨平台改稿时隐去家人的姓名、单位和就诊细节，数字只保留量级。', importance: 5, pinned: true, dueAt: null },
];

export const DEMO_FEEDS_SEED = [
  { food: '新鲜北冰洋鳕鱼', reply: '是新鲜的北冰洋鳕鱼，刘看山吃得很认真。' },
  { food: '热牛奶', reply: '有点烫鼻子，刘看山先吹两口。' },
  { food: '冰镇小银鱼', reply: '冰得胡须一翘。先藏好一条，写完再吃。' },
  { food: '新鲜北冰洋鳕鱼', reply: '刚从渔船上来的吗？连纸条上的鱼味都新鲜。' },
  { food: '热牛奶', reply: '杯子正好暖爪。等你开完会，我把杯垫推回去。' },
  { food: '冰镇小银鱼', reply: '最后一条留在冰箱里。今天先陪你把这一节写完。' },
];

export const DEMO_DIARY_SEED = {
  content: '今天桌边挺安静，帮主人挑出了王小明那条 126 字的追问，还一起把「离开大厂与家庭沟通」的草稿提纲理顺了。下午查了几条知乎热榜，傍晚看了眼模拟持仓，全天忙着干活还没顾上吃小鱼干。',
  mood: 'writing',
  comicTitle: '看山摸鱼未遂记 · 离线演示样张',
  panels: [
    '01 下午：加载知乎热门间隙技能，先帮你筛掉评论区水贴',
    '02 下午：盯住桌面节奏，记下今晚要回王小明的承诺',
    '03 傍晚：翻看知乎 AI Agent 讨论，攒下三条反常识角度',
    '04 傍晚：顺手跑一遍知乎快搜，把高赞长文收进素材篮',
    '05 傍晚：整理文章结构与引用出处，把 AI 腔全部划掉',
    '06 晚上：桌边台灯亮着，忙了一天还没来得及吃小鱼干',
  ],
};

export function searchDemoZhihu(query: string, count = 5): ZhihuSearchItemDTO[] {
  const q = query.trim().toLowerCase();
  if (!q) return DEMO_ZHIHU_SEARCH_POOL.slice(0, count);
  const terms = q.split(/\s+/).filter(Boolean);
  const scored = DEMO_ZHIHU_SEARCH_POOL.map((item) => {
    const hay = `${item.title} ${item.author} ${item.excerpt}`.toLowerCase();
    let score = 0;
    for (const t of terms) {
      if (hay.includes(t)) score += 3;
      for (const ch of t) {
        if (ch.trim() && hay.includes(ch)) score += 0.25;
      }
    }
    return { item, score };
  }).sort((a, b) => b.score - a.score);

  const matched = scored.filter((s) => s.score > 0.5).map((s) => s.item);
  if (matched.length) return matched.slice(0, count);
  return [
    {
      title: `关于「${query.trim()}」的知乎高赞讨论精选（离线演示）`,
      author: '知乎答主精选',
      votes: 1280,
      comments: 146,
      excerpt: `离线演示模式暂未联网；围绕「${query.trim()}」，社区通常最关注三个维度：真实经历样本、可落地的方法边界，以及反方视角的补充证据。`,
      url: `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(query.trim())}`,
      contentType: 'answer',
    },
    ...DEMO_ZHIHU_SEARCH_POOL.slice(0, Math.max(0, count - 1)),
  ];
}

export function pickDemoHotTopic(keywords?: string[]): HotTopicCardDTO {
  if (!keywords?.length) return DEMO_HOT_TOPICS[Math.floor(Date.now() / 60_000) % DEMO_HOT_TOPICS.length];
  const query = keywords.join(' ');
  const selected = DEMO_HOT_TOPICS.find(({ title }) => title === query);
  if (selected) return selected;
  const hits = searchDemoZhihu(query, 5);
  for (const hit of hits) {
    const topic = DEMO_HOT_TOPICS.find(({ url, searchRefs }) => hit.url.startsWith(url + '/') || searchRefs?.some((ref) => ref.url === hit.url));
    if (topic) return topic;
  }
  return DEMO_HOT_TOPICS[0];
}

export function buildDemoZhihuQuickHits(query: string, count = 4): ZhihuQuickHitDTO[] {
  return searchDemoZhihu(query, count).map((item, idx) => ({
    title: item.title,
    author: item.author,
    contentType: item.contentType,
    contentId: `demo-${idx + 1}`,
    excerpt: item.excerpt,
    url: item.url,
    votes: item.votes,
    comments: item.comments,
    topComments: [
      idx === 0
        ? '王小明：能不能展开说说最关键的那一步是怎么做决定的？'
        : '林深：这个视角很实在，少了很多空话。',
    ],
  }));
}

export function buildDemoZhidaAnswer(query: string, model = 'zhida-offline-demo'): ZhihuZhidaAnswerDTO {
  const hits = searchDemoZhihu(query, 2);
  const lines = [
    `围绕「${query}」，离线演示直答整理了社区最核心的三点共识与分歧：`,
    '',
    `1. **核心共识**：${hits[0]?.excerpt ?? '大家普遍更看重可验证的一手经历和清晰边界，而不是抽象结论。'}`,
    `2. **容易忽略的反方视角**：${hits[1]?.excerpt ?? '高赞答案往往偏向成功样本，补上「留下来的人」或「受限于现金流的人」视角，文章说服力会高很多。'}`,
    '3. **建议落笔方式**：先用一句具体读者追问开头，再列出 2–3 条带数字或时间线的亲历证据，最后坦诚写明不适用的人群。',
    '',
    '> 注：当前为纯离线演示模式，结果基于内置知乎样本生成；接入 `zhihu-cli` 后可实时检索全站最新问答。',
  ];
  return { query, model, answer: lines.join('\n') };
}

export function buildDemoQuestionAnswers(questionUrl: string, limit = 3): ZhihuQuestionAnswerDTO[] {
  return DEMO_ZHIHU_SEARCH_POOL.slice(0, limit).map((item, idx) => ({
    contentToken: `demo-ans-${idx + 1}`,
    url: item.url || questionUrl,
    summary: `${item.author}（${item.votes} 赞）：${item.excerpt}`,
  }));
}

export function getDemoStockQuotes(symbols: string[]): StockQuoteDTO[] {
  const now = Date.now();
  return symbols.map((raw) => {
    const sym = raw.trim().toLowerCase();
    const known = DEMO_STOCK_QUOTES[sym];
    if (known) return { ...known, updatedAt: now };
    let hash = 0;
    for (let i = 0; i < sym.length; i++) hash = (hash * 31 + sym.charCodeAt(i)) >>> 0;
    const base = 18 + (hash % 180);
    const pct = Number((((hash % 700) - 320) / 100).toFixed(2));
    const prevClose = Number(base.toFixed(2));
    const price = Number((prevClose * (1 + pct / 100)).toFixed(2));
    const change = Number((price - prevClose).toFixed(2));
    return {
      symbol: sym,
      name: sym.toUpperCase(),
      price,
      prevClose,
      change,
      changePct: pct,
      direction: pct > 0.05 ? 'up' : pct < -0.05 ? 'down' : 'flat',
      updatedAt: now,
    };
  });
}

export interface OfflineChatDecision {
  content: string;
  toolCall?: { name: string; args: string };
}

/**
 * 纯离线模式下的刘看山多场景对话决策器（Electron 与浏览器静态 Demo 共用）。
 * 严守第三人称克制人设，不输出模板 AI 腔；能命中工具就触发真实工具链。
 */
export function decideOfflineChatTurn(userText: string, toolResultJson?: string): OfflineChatDecision {
  const q = userText.trim();

  if (toolResultJson !== undefined) {
    try {
      const data = JSON.parse(toolResultJson);
      if (Array.isArray(data) && data[0]?.author) {
        const c = data[0];
        return {
          content: `有个叫${c.author}的人，写了 ${c.chars ?? String(c.quote ?? '').length} 字。他问：${String(c.quote ?? c.gist ?? '').slice(0, 48)}`,
        };
      }
      if (data?.title && data?.gap) {
        return { content: `热榜上这条值得看：${data.title}。眼下还缺「${data.gap}」这个角度。` };
      }
      if (data?.title && Array.isArray(data?.sections)) {
        return { content: `草稿《${data.title}》已经写进草稿台了，共 ${data.sections.length} 节，去点开就能逐段改。` };
      }
      if (data?.description) {
        return { content: `刘看山看完了这张图：${String(data.description).slice(0, 52)}` };
      }
      if (data?.error) {
        return { content: '刘看山这次没查到现成记录，可以先去知乎雷达粘贴一段评论进来。' };
      }
      return { content: `刘看山查完了，结果已经摆在台面上了。` };
    } catch {
      return { content: '刘看山查完了，结果已经整理好了。' };
    }
  }

  if (/评论|留言|读者|谁回|问我/.test(q)) {
    return { content: '', toolCall: { name: 'read_comments', args: '{"k":1}' } };
  }
  if (/热榜|热点|今天.*聊什么|知乎.*火/.test(q)) {
    return { content: '', toolCall: { name: 'hot_topics', args: '{}' } };
  }
  if (/写草稿|写篇|起草|帮我写|写成文章|生成草稿/.test(q)) {
    const title = q.replace(/^(请|帮我|给我)?(写草稿|写篇文章|写篇|起草|帮我写|生成草稿)[：:\s]*/i, '').trim()
      || '关于离开大厂与家庭沟通的正面回应';
    return {
      content: '',
      toolCall: {
        name: 'write_draft',
        args: JSON.stringify({ title, outline: ['先接住读者的真实追问', '把现金流与沟通底线摊开算', '留给仍在犹豫的人的边界建议'] }),
      },
    };
  }
  if (/看图|这张图|截图|图片里/.test(q)) {
    return { content: '', toolCall: { name: 'see_image', args: '{}' } };
  }
  if (/别提了|不想聊|忘掉|静音/.test(q)) {
    return { content: '好，刘看山先把这个话题收进抽屉，之后不再主动提起。' };
  }
  if (/提醒|答应|明天|周五|ddl|别忘了|记住/i.test(q)) {
    return { content: '记在小纸条上了，到时候刘看山会在桌边轻声提醒你。' };
  }
  if (/股|持仓|大盘|跌|涨|亏|赚|茅台|宁德|腾讯|复盘/.test(q)) {
    return { content: '涨跌先别急着上头，打开「持仓复盘」看看原本写好的止损计划和当时下单的情绪记录。（模拟参考，不构成投资建议）' };
  }
  if (/累|好烦|焦虑|加班|熬夜|压力|撑不住|困/.test(q)) {
    return { content: '刘看山把短尾巴团起来陪你坐一会儿。先喝口温水，把手头这件拆成最小一步，做完就歇。' };
  }
  if (/晚安|去睡|睡觉/.test(q)) {
    return { content: '晚安，电脑合上后刘看山也会乖乖趴下来睡，明天见。' };
  }
  if (/早安|早上好|起床/.test(q)) {
    return { content: '早安，刘看山已经把今天值得回的评论和热榜缺口放在「今日 Ideas」里了。' };
  }
  if (/你好|嗨|hi|hello|在吗|你是谁|介绍一下/i.test(q)) {
    return { content: '刘看山在呢，一只短尾巴北极狐。我可以帮你挑值得回的知乎评论、把聊天变成草稿，也在桌边替你记着答应过的事。' };
  }
  if (/吃|鱼|鳕鱼|牛奶|饿/.test(q)) {
    return { content: '提到北冰洋鳕鱼，刘看山的耳朵竖起来了。去「共同记忆」或者快捷面板都能投喂哦。' };
  }
  if (/怎么回|回复|王小明/.test(q)) {
    return { content: '回王小明别讲大道理，先接住他爸妈一个月没说话那份委屈，再说清楚你当时怎么把止损线摊开给家人看。' };
  }

  const topic = q.length > 18 ? `${q.slice(0, 18)}…` : q;
  return {
    content: `刘看山记下了你说的「${topic}」。现在是离线演示模式，你可以试试说「看看我的评论区」「看今天热榜」或「帮我写草稿」。`,
  };
}

export const DEMO_DEFAULT_FRAMEWORK: DraftFramework = 'viewpoint';
