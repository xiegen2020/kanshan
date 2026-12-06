/**
 * 桌面活动镜像状态机（纯逻辑，零隐私落盘）：
 * - 检测用户正在打字 / 办公 → 桌宠同步进入 `working`（伏案敲键盘）
 * - 检测用户在看盘 / 炒股软件或财经看盘网页 → 桌宠同步进入 `trading`（盯 K 线喝咖啡）
 * - 检测用户在看视频客户端或视频网页 → 桌宠同步进入 `watching`（抱爆米花看片）
 *
 * 所有窗口标题与按键脉搏只在内存瞬时分类，绝不写磁盘或日志。
 */

export type MirroredActivity = 'idle' | 'working' | 'trading' | 'watching';

export type WindowActivityKind = 'trading' | 'watching' | 'work-app' | 'other';

export interface ActivitySample {
  ts: number;
  exe: string;
  title?: string;
  idleSec: number;
  isFullscreen?: boolean;
  /** 可选：工作室当前激活标签（例如 'stock' 持仓复盘页） */
  studioTab?: string;
}

export interface ActivityMirrorOptions {
  /** 键盘敲击后保持 `working` 的持续时长（毫秒），默认 4500ms */
  typingHoldMs?: number;
  /** 切离活动窗口后回退 `idle` 前的防抖宽限时长（毫秒），默认 1500ms */
  releaseGraceMs?: number;
  /** 未启用底层键盘监听时，在办公/IDE 软件中视为正在打字工作的最大空闲秒数，默认 4s */
  workIdleMaxSec?: number;
  /** 非看视频场景下，空闲超过此秒数强制回到 idle（交给 focus/away 接管睡觉），默认 180s */
  awayIdleSec?: number;
  /** 看视频时允许免操作的最长空闲秒数（防止看电影 3 分钟不碰鼠标就睡着），默认 1800s */
  watchingAwayIdleSec?: number;
}

export interface ActivityMirror {
  /** 记录一次隐私安全打字脉搏（不记录按键内容），返回最新镜像状态 */
  recordTyping(ts?: number): MirroredActivity;
  /** 推入一次前景窗口与空闲采样，返回最新镜像状态 */
  update(sample: ActivitySample): MirroredActivity;
  /** 当前镜像状态 */
  current(): MirroredActivity;
  /** 重置内部状态 */
  reset(): void;
}

const TRADING_EXES = new Set([
  'hexin',
  'ths',
  'tdxw',
  'tdx',
  'eastmoney',
  'mainfree',
  'emtrade',
  'futunn',
  'moomoo',
  'tigertrade',
  'dzh',
  'dzh365',
  'htzq',
  'zhangle',
  'gtja',
  'cmschina',
  'guosen',
  'citics',
  'huatai',
  'wind',
  'choice',
  'tradingview',
  'thinkorswim',
  'webull',
  'ibgateway',
  'tws',
  'xueqiu',
  'xiadan',
  'jy',
]);

const WATCHING_EXES = new Set([
  'bilibili',
  'douyin',
  'qiyiclient',
  'iqiyi',
  'qqlive',
  'youkudesktop',
  'youku',
  'mgtv',
  'potplayermini64',
  'potplayermini',
  'potplayer',
  'vlc',
  'mpv',
  'mpc-hc64',
  'mpc-hc',
  'mpc-be64',
  'mpc-be',
  'kodi',
  'plex',
  'jellyfin',
  'netflix',
  'primevideo',
  'iina',
  'wmplayer',
  'video.ui',
  'kuaishou',
  'huya',
  'douyu',
  'twitch',
]);

const WORK_EXES = new Set([
  'code',
  'code - insiders',
  'cursor',
  'windsurf',
  'trae',
  'antigravity',
  'devenv',
  'idea64',
  'webstorm64',
  'pycharm64',
  'goland64',
  'clion64',
  'rider64',
  'sublime_text',
  'notepad',
  'notepad++',
  'winword',
  'excel',
  'powerpnt',
  'wps',
  'et',
  'wpp',
  'obsidian',
  'notion',
  'typora',
  'windowsterminal',
  'powershell',
  'pwsh',
  'cmd',
  'wezterm-gui',
  'alacritty',
  'warp',
  'feishu',
  'lark',
  'dingtalk',
  'wechat',
  'weixin',
  'slack',
  'telegram',
]);

const TRADING_TITLE_RE =
  /(同花顺|东方财富|雪球|股吧|大智慧|通达信|富途|老虎证券|涨乐|持仓复盘|自选股|分时图|k线|行情中心|涨跌幅|上证指数|深证成指|创业板指|沪深300|科创50|恒生指数|纳斯达克|标普500|道琼斯|a股|美股|港股|基金净值|龙虎榜|盯盘|实盘|tradingview|yahoo finance|investing\.com|finviz|bloomberg|nasdaq|nyse|binance|okx|coinbase|robinhood|webull|futu|moomoo|stock quote)/i;

const WATCHING_TITLE_RE =
  /(哔哩哔哩|bilibili|youtube|抖音|douyin|爱奇艺|iqiyi|腾讯视频|优酷|youku|芒果tv|netflix|twitch|vimeo|西瓜视频|虎牙|斗鱼|acfun|韩剧tv|樱花动漫|番剧|电视剧|纪录片|直播间|短视频|tiktok|reels|potplayer|vlc media player|正在播放)/i;

function normalizeExe(exe: string): string {
  return exe.trim().toLowerCase().replace(/^.*[\\/]/, '').replace(/\.exe$/, '');
}

/** 识别前景应用 + 瞬时窗口标题对应的活动类别 */
export function classifyWindowActivity(exe: string, title = ''): WindowActivityKind {
  const name = normalizeExe(exe);
  if (TRADING_EXES.has(name)) return 'trading';
  if (WATCHING_EXES.has(name)) return 'watching';

  const cleanTitle = title.trim();
  if (cleanTitle) {
    if (TRADING_TITLE_RE.test(cleanTitle)) return 'trading';
    if (WATCHING_TITLE_RE.test(cleanTitle)) return 'watching';
  }

  if (WORK_EXES.has(name)) return 'work-app';
  return 'other';
}

export function createActivityMirror(opts: ActivityMirrorOptions = {}): ActivityMirror {
  const typingHoldMs = opts.typingHoldMs ?? 4500;
  const releaseGraceMs = opts.releaseGraceMs ?? 1500;
  const workIdleMaxSec = opts.workIdleMaxSec ?? 4;
  const awayIdleSec = opts.awayIdleSec ?? 180;
  const watchingAwayIdleSec = opts.watchingAwayIdleSec ?? 1800;

  let currentActivity: MirroredActivity = 'idle';
  let lastTypingAt = -Infinity;
  let lastWindowKind: WindowActivityKind = 'other';
  let lastStudioTab: string | undefined;
  let lastActiveAt = -Infinity;

  function compute(ts: number, idleSec: number, windowKind: WindowActivityKind, studioTab?: string): MirroredActivity {
    const effectiveAwaySec = windowKind === 'watching' ? watchingAwayIdleSec : awayIdleSec;
    if (idleSec >= effectiveAwaySec) {
      currentActivity = 'idle';
      return currentActivity;
    }

    const typingActive = ts - lastTypingAt <= typingHoldMs;
    const isTrading = windowKind === 'trading' || studioTab === 'stock';

    // 1. 炒股看盘优先（在同花顺/东方财富里输入股票代码依然保持炒股动作，不跳回普通打字）
    if (isTrading) {
      lastActiveAt = ts;
      currentActivity = 'trading';
      return currentActivity;
    }

    // 2. 正在实际打字 → 立刻陪你敲键盘工作
    if (typingActive) {
      lastActiveAt = ts;
      currentActivity = 'working';
      return currentActivity;
    }

    // 3. 正在看视频应用 / 视频网页 → 抱爆米花陪你看视频
    if (windowKind === 'watching') {
      lastActiveAt = ts;
      currentActivity = 'watching';
      return currentActivity;
    }

    // 4. 兜底：无键盘钩子时，在代码/文档/办公软件里刚有交互也进入 working
    if (windowKind === 'work-app' && idleSec <= workIdleMaxSec) {
      lastActiveAt = ts;
      currentActivity = 'working';
      return currentActivity;
    }

    // 5. 离开活动态时留短防抖窗，避免瞬间 Alt+Tab 抖动闪烁
    if (currentActivity !== 'idle' && ts - lastActiveAt < releaseGraceMs) {
      return currentActivity;
    }

    currentActivity = 'idle';
    return currentActivity;
  }

  return {
    recordTyping(ts = Date.now()) {
      lastTypingAt = ts;
      return compute(ts, 0, lastWindowKind, lastStudioTab);
    },

    update(sample: ActivitySample) {
      lastWindowKind = classifyWindowActivity(sample.exe, sample.title);
      lastStudioTab = sample.studioTab;
      return compute(sample.ts, sample.idleSec, lastWindowKind, lastStudioTab);
    },

    current() {
      return currentActivity;
    },

    reset() {
      currentActivity = 'idle';
      lastTypingAt = -Infinity;
      lastWindowKind = 'other';
      lastStudioTab = undefined;
      lastActiveAt = -Infinity;
    },
  };
}
