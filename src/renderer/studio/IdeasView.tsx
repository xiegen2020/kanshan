import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  ArrowUp,
  AudioLines,
  Bookmark,
  BookOpen,
  Compass,
  Fish,
  Flame,
  HeartHandshake,
  MessageSquareQuote,
  PenLine,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Telescope,
} from 'lucide-react';
import type {
  AppStatusDTO,
  CommentsFetchResult,
  DiaryDTO,
  FocusSnapshotDTO,
  HotTopicCardDTO,
  MemoryDTO,
} from '../../shared/apiTypes';
import { KanshanRig, type KanshanMood } from '../components/KanshanRig';
import { api, errorMessage, publishPetUpdate } from '../lib/api';
import type { DraftSeed } from './DraftView';

interface IdeasProps {
  status?: AppStatusDTO;
  focus?: FocusSnapshotDTO;
  onNavigate: (tab: string) => void;
  onOpenDraft: (seed: DraftSeed) => void;
  onQuickChat: (prompt: string) => void;
  onToggleVoice: () => void;
  onActivity?: (text: string) => void;
}

const ZHIHU_PILLARS = [
  { id: 'quicksearch', label: '站内搜索 & 划词快搜', meta: '知乎高赞 × 本地笔记', icon: Search },
  { id: 'zhihu', label: '知乎直答', meta: '有依据的深度解答', icon: Sparkles },
  { id: 'zhihu', label: '热榜缺口拆解', meta: '已有共识 vs 表达空白', icon: Flame },
  { id: 'zhihu', label: '推荐待答 & 摘要', meta: '挑题直进草稿台', icon: Compass },
  { id: 'zhihu', label: '我的收藏与创作', meta: '激活吃灰收藏夹', icon: Bookmark },
  { id: 'zhihu', label: '报人不报数评论', meta: '挡掉水评只推交锋', icon: MessageSquareQuote },
] as const;

const focusBadgeLabels: Record<string, string> = {
  focus: '专注自动静默中',
  normal: '正常轻陪伴',
  distracted: '稍作休息可聊',
  away: '桌前暂离待机',
  dnd: '手动勿扰静音',
};

function timeGreeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了，刘看山还在桌角陪着。';
  if (h < 11) return '早安，刘看山陪你把知乎读透、写透。';
  if (h < 14) return '中午好，先歇口气，看看今天值得深想的话。';
  if (h < 19) return '下午好，刘看山已把杂音挡在外面。';
  return '晚上好，边聊两句，顺手把想法落成草稿。';
}

export function IdeasView({
  status,
  focus,
  onNavigate,
  onOpenDraft,
  onQuickChat,
  onToggleVoice,
  onActivity,
}: IdeasProps) {
  const [comments, setComments] = useState<CommentsFetchResult>();
  const [hot, setHot] = useState<HotTopicCardDTO>();
  const [promises, setPromises] = useState<MemoryDTO[]>([]);
  const [diary, setDiary] = useState<DiaryDTO>();
  const [loading, setLoading] = useState(true);
  const [feedToast, setFeedToast] = useState('');
  const [justFed, setJustFed] = useState(false);
  const [err, setErr] = useState('');
  const [dockInput, setDockInput] = useState('');

  async function refreshAll() {
    setLoading(true);
    setErr('');
    try {
      const [c, h, p, d] = await Promise.all([
        api.fetchComments({ mode: status?.demoMode ? 'demo' : 'cli', limit: 2 }).catch(() => undefined),
        api.fetchHotTopic({ preferDemo: status?.demoMode }).catch(() => undefined),
        api.listDuePromises().catch(() => []),
        api.listDiary().catch(() => []),
      ]);
      if (c) setComments(c);
      if (h) setHot(h);
      setPromises(p);
      setDiary(d[0]);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshAll();
    const off = api.onAppEvent((ev) => {
      if (ev === 'diary:updated') {
        void api.listDiary().then((d) => setDiary(d[0])).catch(() => {});
      }
    });
    return () => off();
  }, [status?.demoMode]);

  async function quickFeed() {
    try {
      const log = await api.feedPet('新鲜北冰洋鳕鱼');
      publishPetUpdate({ state: 'eat', reply: log.reply });
      setFeedToast(log.reply);
      setJustFed(true);
      onActivity?.('喂了刘看山一条新鲜北冰洋鳕鱼');
      window.setTimeout(() => {
        setFeedToast('');
        setJustFed(false);
      }, 4200);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }

  function submitDock(e: FormEvent) {
    e.preventDefault();
    const clean = dockInput.trim();
    if (!clean) return;
    setDockInput('');
    onQuickChat(clean);
  }

  const topComment = comments?.comments[0];
  const voiceLive = Boolean(status && ['connecting', 'listening', 'speaking', 'active', 'running'].includes(status.voiceState));
  const todayLabel = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
  const heroMood: KanshanMood = justFed
    ? 'eat'
    : status?.voiceState === 'speaking'
      ? 'speaking'
      : voiceLive
        ? 'calling'
        : focus?.manualDnd
          ? 'working'
          : 'idle';

  return (
    <div className="muse-ideas-shell">
      <div className="muse-ideas-scroll">
        <section className="muse-ideas" aria-labelledby="ideas-heading">
          {/* 轻盈伙伴迎候区：一屏交代清楚 知乎能力 × 学习 × 情感陪伴 */}
          <header className="muse-greeting">
            <div>
              <div className="muse-greeting-date">
                <span>{todayLabel}</span>
                <span aria-hidden="true">·</span>
                <span className="muse-pillar-kicker">知乎能力 × 学习沉淀 × 情感陪伴</span>
              </div>
              <h1 id="ideas-heading">{timeGreeting()}</h1>
              <p className="muse-greeting-sub">
                {focus?.manualDnd
                  ? '当前处于勿扰静音，刘看山只在你主动开口时回应。'
                  : '把知乎社区的真实讨论接进桌面——查得清、学得住、写得出，也有分寸地陪在桌角。'}
              </p>
              <div className="muse-greeting-actions">
                <button
                  type="button"
                  className="button primary"
                  style={{ borderRadius: 999, paddingInline: 16 }}
                  disabled={!status?.voiceReady && status?.llmModel !== '纯离线演示引擎'}
                  onClick={onToggleVoice}
                >
                  <AudioLines />
                  {voiceLive ? '通话中 · 看实时草稿' : '接听看山来电 · 边聊边写'}
                </button>
                <button
                  type="button"
                  className="button ghost"
                  style={{ borderRadius: 999 }}
                  onClick={() => onNavigate('zhihu')}
                >
                  <Telescope /> 进入知乎能力台
                </button>
                <button
                  type="button"
                  className="button ghost"
                  style={{ borderRadius: 999 }}
                  onClick={() => void quickFeed()}
                >
                  <Fish /> 喂北冰洋鳕鱼
                </button>
                <button
                  type="button"
                  className="icon-button"
                  title="刷新今日主场"
                  aria-label="刷新今日主场"
                  disabled={loading}
                  onClick={() => void refreshAll()}
                >
                  <RefreshCw className={loading ? 'spin' : ''} />
                </button>
              </div>
              {feedToast && (
                <p className="muse-toast" role="status">
                  {feedToast}
                </p>
              )}
              {err && <p className="feedback error" style={{ marginTop: 10 }}>{err}</p>}
            </div>

            <div className="muse-greeting-avatar" aria-hidden="true">
              <div className="muse-avatar-halo" />
              <KanshanRig mood={heroMood} aria-label="" />
            </div>
          </header>

          {/* 精简三轴 Bento：去杂乱，100% 聚焦 知乎能力 / 学习闭环 / 情感陪伴 */}
          <div className="muse-bento">
            {/* 顶部全宽：知乎生态 7 项官方能力矩阵入口 */}
            <article className="muse-space-card muse-zhihu-strip bento-span-12">
              <div className="muse-card-head">
                <span className="muse-card-label">
                  <Telescope /> 核心主体 · 知乎生态能力直连（7 项官方接口）
                </span>
                <span className="tag accent">
                  <ShieldCheck size={12} /> 严格只读 · 零代发 · 发布权 100% 在人
                </span>
              </div>
              <div className="muse-zhihu-chip-grid">
                {ZHIHU_PILLARS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.label}
                      type="button"
                      className="muse-zhihu-chip"
                      onClick={() => onNavigate(item.id)}
                    >
                      <Icon size={15} />
                      <span>
                        <strong>{item.label}</strong>
                        <small>{item.meta}</small>
                      </span>
                      <ArrowRight size={13} className="muse-zhihu-chip-arrow" />
                    </button>
                  );
                })}
              </div>
            </article>

            {/* 主卡（7 列）：知乎来信 · 报人不报数 + 一键落稿 */}
            <article className="muse-space-card featured bento-span-7">
              <div className="muse-card-head">
                <span className="muse-card-label">
                  <MessageSquareQuote /> 知乎来信 · 报人不报数
                </span>
                {comments?.sourceLabel && <span className="tag">{comments.sourceLabel}</span>}
              </div>
              {topComment ? (
                <>
                  <h2 className="tnum">
                    {topComment.author} 写了 {topComment.chars} 字
                  </h2>
                  <blockquote className="muse-editorial-quote">“{topComment.quote}”</blockquote>
                  <p className="muse-gap-text">{topComment.gist}</p>
                  <div className="muse-card-foot">
                    <button
                      type="button"
                      className="button primary"
                      onClick={() =>
                        onOpenDraft({
                          title: `回应 ${topComment.author} 的追问`,
                          comments: [
                            {
                              id: topComment.id,
                              author: topComment.author,
                              text: topComment.rawText,
                              likes: topComment.likes,
                            },
                          ],
                          sourceNote: `来自 ${topComment.author} 的 ${topComment.chars} 字评论`,
                        })
                      }
                    >
                      <PenLine /> 边聊边写成草稿
                    </button>
                    <button type="button" className="button ghost" onClick={() => onNavigate('zhihu')}>
                      找回想说的话 <ArrowRight />
                    </button>
                  </div>
                </>
              ) : (
                <p className="muted">
                  {loading
                    ? '刘看山正在翻评论区，挑一条真正值得回的话…'
                    : '暂未拉到评论，可以去「知乎能力台」粘贴一段评论区原文。'}
                </p>
              )}
            </article>

            {/* 右卡（5 列）：学习闭环 · 热榜缺口 × 划词双源快搜 */}
            <article className="muse-space-card bento-span-5">
              <div className="muse-card-head">
                <span className="muse-card-label">
                  <Flame /> 学习闭环 · 热榜缺口 × 划词快搜
                </span>
                {hot && <span className={hot.source === 'live' ? 'tag accent' : 'tag'}>{hot.source === 'live' ? '实时热榜' : '示例热榜'}</span>}
              </div>
              {hot ? (
                <>
                  <h2>{hot.title}</h2>
                  <p className="muse-gap-text muse-gap-clamp">
                    <strong>没被说透的缺口：</strong>
                    {hot.gap}
                  </p>
                  {hot.angles.length > 0 && (
                    <div className="muse-angle-list">
                      {hot.angles.slice(0, 2).map((angle, i) => (
                        <button
                          type="button"
                          key={i}
                          className="muse-angle-chip"
                          title={angle}
                          onClick={() => onOpenDraft({
                        title: angle,
                        angle,
                        thesis: hot.gap,
                        comments: hot.searchRefs
                          .filter((ref) => ref.excerpt?.trim() || ref.title.trim())
                          .map((ref, idx) => ({
                            id: `ideas-hot-${idx + 1}-${Date.now()}`,
                            author: ref.author || '知乎高赞答主',
                            text: [
                              ref.title,
                              ref.excerpt || '',
                              ...(ref.topComments?.slice(0, 2).map((c) => `热评：${c}`) ?? []),
                            ].filter(Boolean).join('\n'),
                            likes: ref.votes,
                            sourceKind: 'hot_ref' as const,
                            title: ref.title,
                            url: ref.url,
                          })),
                        sourceNote: `来自热榜《${hot.title}》`,
                      })}
                        >
                          <span>{angle}</span>
                          <ArrowRight />
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="muse-card-foot">
                    <button type="button" className="button ghost" onClick={() => onNavigate('quicksearch')}>
                      <Search size={14} /> 划词双源快搜 &amp; 采料篮
                    </button>
                    <button type="button" className="button text-button" onClick={() => onNavigate('zhihu')}>
                      更多知乎能力 <ArrowRight />
                    </button>
                  </div>
                </>
              ) : (
                <p className="muted">刘看山正在拆解今日热榜的共识与表达缺口…</p>
              )}
            </article>

            {/* 底排全宽：情感陪伴 · 有记忆、有边界、有底线 */}
            <article className="muse-space-card muse-companion-banner bento-span-12">
              <div className="muse-card-head">
                <span className="muse-card-label">
                  <HeartHandshake /> 情感陪伴 · 有记忆、有边界、有底线
                </span>
                <span className="tag">
                  {focus ? focusBadgeLabels[focus.state] ?? '正常轻陪伴' : '桌面感知待机'}
                </span>
              </div>
              <div className="muse-companion-split">
                <div className="muse-companion-story">
                  {promises.length > 0 ? (
                    <div className="muse-promise-pill">
                      <small>记着的约定</small>
                      <p>「{promises[0].content}」—— 还继续吗？不做刘看山就不惦记了。</p>
                    </div>
                  ) : (
                    <p className="muse-gap-text">对话里随口答应的事，刘看山会悄悄记下，到点再轻声问一句，从不催促说教。</p>
                  )}
                  <div className="muse-diary-note">
                    <small>刘看山的一行日记</small>
                    <p>{diary?.content || '今天桌面很安静，刘看山把茶杯推近了半寸。'}</p>
                  </div>
                </div>
                <div className="muse-companion-pillars">
                  <div className="muse-trust-item">
                    <strong>懂分寸的专注静默</strong>
                    <span>认真学/写代码时自动闭嘴，不读标题、不锁机监控</span>
                  </div>
                  <div className="muse-trust-item">
                    <strong>闭嘴的权力</strong>
                    <span>右键任意一句「以后别提这个」，写入永不衰减硬边界</span>
                  </div>
                  <div className="muse-trust-item">
                    <strong>本地心理危机护栏</strong>
                    <span>极端情绪零幻觉本地拦截，直给公益热线且不入记忆</span>
                  </div>
                </div>
              </div>
              <div className="muse-card-foot">
                <button type="button" className="button ghost" onClick={() => onNavigate('memory')}>
                  <BookOpen size={14} /> 翻纸条墙、日记与边界记忆
                </button>
                <button type="button" className="button text-button" onClick={() => onNavigate('journal')}>
                  做一张今日手帐分享卡 <ArrowRight />
                </button>
              </div>
            </article>
          </div>
        </section>
      </div>

      {/* 底部悬浮 Omni-Composer */}
      <div className="muse-floating-dock-bar">
        <form className="muse-floating-dock" onSubmit={submitDock} aria-label="快速给刘看山发消息">
          <KanshanRig mood="idle" compact className="muse-dock-avatar" aria-label="" />
          <input
            className="muse-dock-input"
            value={dockInput}
            placeholder="直接跟刘看山说一句，比如「帮我查知乎直答…」或「看看今天谁写了长评论」…"
            onChange={(e) => setDockInput(e.target.value)}
          />
          <button
            type="submit"
            className="muse-dock-send"
            aria-label="发送给刘看山"
            disabled={!dockInput.trim()}
          >
            <ArrowUp />
          </button>
        </form>
      </div>
    </div>
  );
}
