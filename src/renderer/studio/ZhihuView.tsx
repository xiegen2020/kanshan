import { useEffect, useRef, useState } from 'react';
import { DEMO_HOT_TOPICS } from '../../core/offline/demoCatalog';
import { ArrowDownRight, ArrowRight, RefreshCw, Telescope } from 'lucide-react';
import type {
  CommentsFetchResult, CommentSourceMode, HotTopicCardDTO, ReplyCoachDTO,
  ZhihuMeOverviewDTO, ZhihuQuestionAnswerDTO, ZhihuQuestionRecDTO, ZhihuSearchItemDTO, ZhihuZhidaAnswerDTO,
} from '../../shared/apiTypes';
import { api, errorMessage } from '../lib/api';
import type { DraftSeed } from './DraftView';

const sources: Array<{ mode: CommentSourceMode; label: string }> = [
  { mode: 'cli', label: '真实知乎账号' },
  { mode: 'paste', label: '粘贴导入' },
  { mode: 'demo', label: '示例数据' },
];

export function ZhihuView({ demoMode, offlineDemo = false, onOpenDraft }: { demoMode: boolean; offlineDemo?: boolean; onOpenDraft: (seed: DraftSeed) => void }) {
  const [mode, setMode] = useState<CommentSourceMode>(demoMode ? 'demo' : 'cli');
  const [pasted, setPasted] = useState('');
  const [result, setResult] = useState<CommentsFetchResult>();
  const [index, setIndex] = useState(0);
  const [loadingComments, setLoadingComments] = useState(true);
  const [commentsError, setCommentsError] = useState('');
  const [coach, setCoach] = useState<ReplyCoachDTO>();
  const [loadingCoach, setLoadingCoach] = useState(false);
  const [coachError, setCoachError] = useState('');
  const [keywords, setKeywords] = useState('');
  const [topic, setTopic] = useState<HotTopicCardDTO>();
  const [loadingTopic, setLoadingTopic] = useState(true);
  const [topicError, setTopicError] = useState('');
  const commentRequest = useRef(0);
  const coachRequest = useRef(0);
  const topicRequest = useRef(0);

  function resetCoach() {
    coachRequest.current++;
    setCoach(undefined);
    setCoachError('');
    setLoadingCoach(false);
  }

  async function loadComments(nextMode: CommentSourceMode, raw?: string) {
    const request = ++commentRequest.current;
    resetCoach();
    setIndex(0);
    setResult(undefined);
    setCommentsError('');
    setLoadingComments(true);
    try {
      const next = raw === undefined ? await api.fetchComments({ mode: nextMode, limit: 8 }) : await api.pasteComments(raw);
      if (request === commentRequest.current) setResult(next);
    } catch (cause) {
      if (request === commentRequest.current) setCommentsError(errorMessage(cause));
    } finally {
      if (request === commentRequest.current) setLoadingComments(false);
    }
  }

  async function loadTopic(raw: string, exact = false) {
    const request = ++topicRequest.current;
    const words = exact ? [raw] : raw.split(/[\s,，、]+/).filter(Boolean);
    setLoadingTopic(true);
    setTopicError('');
    try {
      const next = await api.fetchHotTopic({ keywords: words.length ? words : undefined, preferDemo: demoMode });
      if (request === topicRequest.current) setTopic(next);
    } catch (cause) {
      if (request === topicRequest.current) setTopicError(errorMessage(cause));
    } finally {
      if (request === topicRequest.current) setLoadingTopic(false);
    }
  }

  useEffect(() => {
    const source = demoMode ? 'demo' : 'cli';
    setMode(source);
    setTopic(undefined);
    void loadComments(source);
    void loadTopic(keywords);
    return () => {
      commentRequest.current++;
      coachRequest.current++;
      topicRequest.current++;
    };
  }, [demoMode]);

  const comment = result?.comments[index];

  async function suggestReply() {
    if (!comment || loadingCoach) return;
    const request = ++coachRequest.current;
    setLoadingCoach(true);
    setCoachError('');
    try {
      const next = await api.suggestReply({ author: comment.author, text: comment.rawText });
      if (request === coachRequest.current) setCoach(next);
    } catch (cause) {
      if (request === coachRequest.current) setCoachError(errorMessage(cause));
    } finally {
      if (request === coachRequest.current) setLoadingCoach(false);
    }
  }

  return <section className="page-view" aria-labelledby="zhihu-heading">
    <header className="page-header">
      <div>
        <h1 id="zhihu-heading">知乎能力台</h1>
        <p>直连 7 项知乎官方能力：评论来信、热榜缺口、站内搜索、知乎直答、推荐待答、高赞摘要与我的收藏（只读不代发）。</p>
      </div>
    </header>
    <div className="radar-layout">
      <section className="card stack" aria-labelledby="radar-comments">
        <div className="section-header"><h2 id="radar-comments">评论来信</h2>
          <button className="icon-button" aria-label="刷新评论" title="刷新评论" disabled={loadingComments}
            onClick={() => void loadComments(mode)}><RefreshCw /></button>
        </div>
        <div className="segmented" aria-label="评论来源">
          {sources.map((source) => <button key={source.mode} aria-pressed={mode === source.mode} onClick={() => {
            if (mode === source.mode) return;
            setMode(source.mode);
            void loadComments(source.mode);
          }}>{source.label}</button>)}
        </div>
        {mode === 'paste' && <form className="stack" onSubmit={(event) => {
          event.preventDefault();
          if (pasted.trim()) void loadComments('paste', pasted.trim());
        }}>
          <label className="field">粘贴知乎评论<textarea rows={5} value={pasted} placeholder="可用空行分隔评论，作者可写在每条开头。"
            onChange={(event) => setPasted(event.target.value)} /></label>
          <button className="button ghost align-start" disabled={loadingComments || !pasted.trim()}>导入评论</button>
        </form>}
        {result && <div className="inline">
          <span className={result.fallbackUsed || demoMode || result.mode === 'demo' ? 'tag warning' : 'tag accent'}>
            {result.sourceLabel}
          </span>
        </div>}
        {result?.fallbackUsed && result.sourceLabel.includes('暂无评论') && <small className="muted">
          当前授权知乎账号下的回答/文章评论数为 0，因此自动展示了示例数据；可点上方「粘贴导入」，或使用下方真实的站内搜索、直答、推荐待答与我的收藏。
        </small>}
        {loadingComments && <p role="status" className="muted">刘看山正在找值得读的评论…</p>}
        {commentsError && <p role="alert" className="feedback error">{commentsError}</p>}
        {result && !comment && <p className="muted">这个来源暂时没有可推荐的评论。</p>}
        {comment && <>
          <article className="comment-letter stack" aria-live="polite">
            <div className="section-header"><h3>{comment.author}</h3>
              <button className="button ghost" disabled={(result?.comments.length ?? 0) < 2} onClick={() => {
                resetCoach();
                setIndex((index + 1) % result!.comments.length);
              }}>换一条<ArrowRight /></button>
            </div>
            {comment.gist && <p>{comment.gist}</p>}
            <blockquote>{comment.quote || comment.rawText}</blockquote>
            {comment.rawText !== comment.quote && comment.quote && <details className="disclosures">
              <summary>展开评论原文</summary><p className="preserve-lines">{comment.rawText}</p>
            </details>}
          </article>
          <div className="inline">
            <button className="button primary" disabled={loadingCoach} onClick={() => void suggestReply()}>
              {loadingCoach ? '刘看山正在想…' : '帮我找回想说的话'}
            </button>
            <button className="button ghost" onClick={() => onOpenDraft({
              comments: [{ id: comment.id, author: comment.author, text: comment.rawText, likes: comment.likes }],
              sourceNote: (result?.sourceLabel ?? '评论') + ' · ' + comment.author,
            })}><ArrowDownRight />转去草稿台</button>
          </div>
          {coachError && <p role="alert" className="feedback error">{coachError}</p>}
          {coach && <div className="inset-card stack" aria-live="polite">
            <h3>刘看山的追问</h3>
            <dl className="detail-list"><dt>交锋点</dt><dd>{coach.tension}</dd>
              {coach.matchedMemory && <><dt>想起的事</dt><dd>{coach.matchedMemory}</dd></>}
              {coach.openerHint && <><dt>开口线索</dt><dd>{coach.openerHint}</dd></>}
            </dl>
            <ul className="bullet-list">{coach.prompts.map((prompt, position) => <li key={position}>{prompt}</li>)}</ul>
            {coach.antiTemplateNote && <p className="muted">{coach.antiTemplateNote}</p>}
          </div>}
        </>}
      </section>
      <section className="card stack" aria-labelledby="radar-hot">
        <div className="section-header"><h2 id="radar-hot"><Telescope />热榜带话</h2>
          {topic && <span className={topic.source === 'demo' ? 'tag warning' : 'tag'}>{topic.source === 'demo' ? '示例话题' : '实时热榜'}</span>}
        </div>
        <form className="stack" onSubmit={(event) => { event.preventDefault(); void loadTopic(keywords); }}>
          <label className="field">关键词<input value={keywords} placeholder="例如：职场、远程工作" onChange={(event) => setKeywords(event.target.value)} /></label>
          <button className="button ghost align-start" disabled={loadingTopic}><RefreshCw />{loadingTopic ? '正在找话题…' : '刷新话题'}</button>
        </form>
        {offlineDemo && (
          <label className="field">离线示例话题
            <select value={topic?.title ?? ''} onChange={(event) => void loadTopic(event.target.value, true)}>
              <option value="" disabled>选择话题</option>
              {DEMO_HOT_TOPICS.map(({ title }) => <option key={title}>{title}</option>)}
            </select>
          </label>
        )}
        {topicError && <p role="alert" className="feedback error">{topicError}</p>}
        {topic && <>
          <h3 className="topic-title">{topic.url ? <a href={topic.url} target="_blank" rel="noreferrer">{topic.title}</a> : topic.title}</h3>
          {topic.summary && <p className="muted">{topic.summary}</p>}
          <dl className="detail-list"><dt>为什么带回来</dt><dd>{topic.why}</dd>
            <dt>已有共识</dt><dd>{topic.consensus}</dd><dt>没讲透的地方</dt><dd>{topic.gap}</dd>
          </dl>
          {Boolean(topic.angles.length) && <div className="stack"><h3>写作切口</h3>
            {topic.angles.map((angle, position) => <button className="button ghost angle-button" key={position}
              onClick={() => onOpenDraft({
                title: angle,
                angle,
                thesis: topic.gap,
                comments: topic.searchRefs
                  .filter((ref) => ref.excerpt?.trim() || ref.title.trim())
                  .map((ref, idx) => ({
                    id: `hot-ref-${idx + 1}-${Date.now()}`,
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
                sourceNote: '来自热榜《' + topic.title + '》',
              })}>{angle}<ArrowRight /></button>)}
          </div>}
          {Boolean(topic.searchRefs.length) && <details className="disclosures"><summary>搜索参考</summary>
            <ul className="reference-list">{topic.searchRefs.map((ref, position) => <li key={position}>
              <a href={ref.url} target="_blank" rel="noreferrer">{ref.title}</a><small>{ref.author} · {ref.votes} 赞同</small>
            </li>)}</ul>
          </details>}
        </>}
      </section>
    </div>
    <div className="radar-layout" style={{ minWidth: 0 }}>
      <ZhihuSearchCard onOpenDraft={onOpenDraft} />
      <ZhihuDiscoveryCard onOpenDraft={onOpenDraft} />
    </div>
  </section>;
}

type DraftOpener = (seed: DraftSeed) => void;
type LoadState<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: T };

function shortExcerpt(text: string) {
  const characters = Array.from(text.trim().replace(/\s+/g, ' '));
  return characters.length > 160 ? characters.slice(0, 159).join('') + '…' : characters.join('');
}

function ZhihuSearchCard({ onOpenDraft }: { onOpenDraft: DraftOpener }) {
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ZhihuSearchItemDTO[]>();
  const [zhida, setZhida] = useState<ZhihuZhidaAnswerDTO>();
  const [loading, setLoading] = useState<'search' | 'zhida'>();
  const [error, setError] = useState('');
  const request = useRef(0);

  useEffect(() => () => { request.current++; }, []);

  async function submit(action: 'search' | 'zhida') {
    const text = query.trim();
    if (!text || loading) return;
    const id = ++request.current;
    setLoading(action);
    setError('');
    try {
      if (action === 'search') {
        setSearchResults(undefined);
        const items = await api.searchZhihu({ query: text, count: 5 });
        if (id === request.current) setSearchResults(items);
      } else {
        setZhida(undefined);
        const answer = await api.answerZhida({ query: text });
        if (id === request.current) setZhida(answer);
      }
    } catch (cause) {
      if (id === request.current) setError(errorMessage(cause));
    } finally {
      if (id === request.current) setLoading(undefined);
    }
  }

  return <section className="card stack" aria-labelledby="radar-search">
    <h2 id="radar-search">知乎站内搜索 &amp; 直答</h2>
    <form className="stack" onSubmit={(event) => { event.preventDefault(); void submit('search'); }}>
      <input className="input" type="search" aria-label="知乎搜索或直答关键词" value={query}
        placeholder="输入关键词搜知乎高赞回答，或直接问知乎直答…" onChange={(event) => setQuery(event.target.value)} />
      <div className="inline">
        <button type="submit" className="button primary" disabled={!!loading || !query.trim()}>搜知乎</button>
        <button type="button" className="button ghost" disabled={!!loading || !query.trim()}
          onClick={() => void submit('zhida')}>知乎直答</button>
      </div>
    </form>
    {loading && <p className="muted" role="status">{loading === 'search' ? '正在搜索知乎…' : '知乎直答正在生成回答…'}</p>}
    {error && <p className="feedback error" role="alert">{error}</p>}
    {zhida && <div className="inset-card stack">
      <span className="tag accent align-start">知乎直答 · {zhida.model}</span>
      <p className="preserve-lines">{zhida.answer}</p>
      <button type="button" className="button ghost align-start" onClick={() => onOpenDraft({
        title: zhida.query,
        comments: [{
          id: 'zhida-' + Date.now(),
          author: `知乎直答 (${zhida.model})`,
          text: zhida.answer,
          likes: 0,
          sourceKind: 'zhihu_answer',
          title: zhida.query,
        }],
        sourceNote: '知乎直答 · ' + zhida.query,
      })}>转去草稿台</button>
    </div>}
    {searchResults?.length === 0 && <p className="muted" role="status">未找到相关结果。</p>}
    {!!searchResults?.length && <ul className="ruled-list" aria-label="知乎搜索结果">
      {searchResults.map((item, idx) => <li key={`${item.url}-${idx}`}>
        <h3 className="topic-title"><a href={item.url} target="_blank" rel="noreferrer">{item.title}</a></h3>
        <div className="inline">
          <small className="muted">{item.author || '知乎答主'}</small>
          <span className="tag">{item.votes} 赞同 · {item.comments} 评论</span>
        </div>
        {item.excerpt && <p className="muted">{shortExcerpt(item.excerpt)}</p>}
        <button type="button" className="button ghost align-start" onClick={() => onOpenDraft({
          title: item.title,
          comments: [{
            id: 'search-' + idx + '-' + Date.now(),
            author: item.author || '知乎答主',
            text: [item.title, item.excerpt].filter(Boolean).join('\n'),
            likes: item.votes,
            sourceKind: 'zhihu_search',
            title: item.title,
            url: item.url,
          }],
          sourceNote: '知乎搜索 · ' + item.title,
        })}>转去草稿台</button>
      </li>)}
    </ul>}
  </section>;
}

function ZhihuDiscoveryCard({ onOpenDraft }: { onOpenDraft: DraftOpener }) {
  const [tab, setTab] = useState<'recommend' | 'overview'>('recommend');
  const [topicFilter, setTopicFilter] = useState('');
  const [recommendations, setRecommendations] = useState<LoadState<ZhihuQuestionRecDTO[]>>({ status: 'loading' });
  const [overview, setOverview] = useState<LoadState<ZhihuMeOverviewDTO>>({ status: 'loading' });
  const lifetime = useRef(0);

  async function loadRecommendations(filter: string) {
    const active = lifetime.current;
    const query = filter.trim();
    setRecommendations({ status: 'loading' });
    try {
      const data = await api.recommendZhihuQuestions(query ? { query, count: 5 } : { count: 5 });
      if (active === lifetime.current) setRecommendations({ status: 'ready', data });
    } catch (cause) {
      if (active === lifetime.current) setRecommendations({ status: 'error', message: errorMessage(cause) });
    }
  }

  async function loadOverview() {
    const active = lifetime.current;
    setOverview({ status: 'loading' });
    try {
      const data = await api.fetchZhihuMeOverview();
      if (active === lifetime.current) setOverview({ status: 'ready', data });
    } catch (cause) {
      if (active === lifetime.current) setOverview({ status: 'error', message: errorMessage(cause) });
    }
  }

  useEffect(() => {
    const active = ++lifetime.current;
    // A discarded mount can cancel the initial requests before they start.
    queueMicrotask(() => {
      if (active !== lifetime.current) return;
      void loadRecommendations('');
      void loadOverview();
    });
    return () => { lifetime.current++; };
  }, []);

  const recommend = tab === 'recommend';
  const current = recommend ? recommendations : overview;
  const refreshLabel = recommend ? '刷新推荐待答' : '刷新我的收藏与创作';

  return <section className="card stack" aria-labelledby="radar-discovery">
    <div className="section-header">
      <h2 id="radar-discovery">推荐待答问题 &amp; 我的知乎收藏</h2>
      <button type="button" className="icon-button" aria-label={refreshLabel} title={refreshLabel}
        disabled={current.status === 'loading'}
        onClick={() => { if (recommend) void loadRecommendations(topicFilter); else void loadOverview(); }}><RefreshCw /></button>
    </div>
    <div className="segmented align-start" role="group" aria-label="知乎内容">
      <button type="button" aria-pressed={recommend} onClick={() => setTab('recommend')}>推荐待答</button>
      <button type="button" aria-pressed={!recommend} onClick={() => setTab('overview')}>我的收藏与创作</button>
    </div>
    {recommend && <form className="inline" onSubmit={(event) => {
      event.preventDefault();
      if (recommendations.status !== 'loading') void loadRecommendations(topicFilter);
    }}>
      <input className="input" style={{ flex: '1 1 10rem' }} type="search" aria-label="筛选待答话题" value={topicFilter}
        placeholder="按话题筛选（选填）" onChange={(event) => setTopicFilter(event.target.value)} />
      <button type="submit" className="button ghost" disabled={current.status === 'loading'}>筛选</button>
    </form>}
    {current.status === 'loading' && <p className="muted" role="status">
      {recommend ? '正在加载推荐待答…' : '正在加载我的收藏与创作…'}
    </p>}
    {current.status === 'error' && <p className="feedback error" role="alert">{current.message}</p>}
    {recommend && recommendations.status === 'ready' && (
      recommendations.data.length ? <ul className="ruled-list" aria-label="推荐待答问题">
        {recommendations.data.map((item) => <RecommendedQuestion key={item.url} item={item} onOpenDraft={onOpenDraft} />)}
      </ul> : <p className="muted">暂无推荐待答问题。</p>
    )}
    {!recommend && overview.status === 'ready' && <ZhihuOverview overview={overview.data} onOpenDraft={onOpenDraft} />}
  </section>;
}

function RecommendedQuestion({ item, onOpenDraft }: { item: ZhihuQuestionRecDTO; onOpenDraft: DraftOpener }) {
  const [expanded, setExpanded] = useState(false);
  const [answers, setAnswers] = useState<LoadState<ZhihuQuestionAnswerDTO[]>>();
  const request = useRef(0);

  useEffect(() => () => { request.current++; }, []);

  async function toggleAnswers() {
    setExpanded(!expanded);
    if (expanded || answers?.status === 'loading' || answers?.status === 'ready') return;
    const id = ++request.current;
    setAnswers({ status: 'loading' });
    try {
      const data = await api.fetchZhihuQuestionAnswers({ questionUrl: item.url, limit: 3 });
      if (id === request.current) setAnswers({ status: 'ready', data });
    } catch (cause) {
      if (id === request.current) setAnswers({ status: 'error', message: errorMessage(cause) });
    }
  }

  return <li>
    <h3 className="topic-title"><a href={item.url} target="_blank" rel="noreferrer">{item.title}</a></h3>
    <div className="inline">
      <button type="button" className="button ghost" aria-expanded={expanded}
        onClick={() => void toggleAnswers()}>{expanded ? '收起高赞摘要' : '看高赞摘要'}</button>
      <button type="button" className="button ghost" onClick={() => onOpenDraft({
        title: item.title,
        comments: answers?.status === 'ready'
          ? answers.data
              .filter((a) => a.summary.trim())
              .map((a, idx) => ({
                id: `q-ans-${a.contentToken || idx}`,
                author: `高赞回答 ${idx + 1}`,
                text: a.summary,
                likes: 0,
                sourceKind: 'zhihu_search' as const,
                title: item.title,
                url: a.url,
              }))
          : undefined,
        sourceNote: '知乎推荐待答 · ' + item.title,
      })}>写这个题</button>
    </div>
    {expanded && answers && <div className="inset-card stack">
      {answers.status === 'loading' && <p className="muted" role="status">正在加载高赞摘要…</p>}
      {answers.status === 'error' && <p className="feedback error" role="alert">{answers.message}</p>}
      {answers.status === 'ready' && (answers.data.length ? <ol className="ruled-list" aria-label="高赞回答摘要">
        {answers.data.map((answer, index) => <li key={answer.contentToken || answer.url}>
          <p>{answer.summary || '这条回答暂无摘要。'}</p>
          <div className="reference-list"><a href={answer.url} target="_blank" rel="noreferrer">查看回答 {index + 1}</a></div>
        </li>)}
      </ol> : <p className="muted">暂无高赞回答摘要。</p>)}
    </div>}
  </li>;
}

function ZhihuOverview({ overview, onOpenDraft }: { overview: ZhihuMeOverviewDTO; onOpenDraft: DraftOpener }) {
  const { stats, favorites } = overview;
  return <>
    {stats && <dl className="focus-metrics" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
      <div><dt>总浏览</dt><dd>{stats.viewCount.toLocaleString()}</dd></div>
      <div><dt>回答</dt><dd>{stats.answerCount.toLocaleString()}</dd></div>
      <div><dt>收获喜欢</dt><dd>{stats.likeCount.toLocaleString()}</dd></div>
      <div><dt>关注者</dt><dd>{stats.followerCount.toLocaleString()}</dd></div>
    </dl>}
    {favorites.length ? <ul className="ruled-list" aria-label="我的知乎收藏">
      {favorites.map((item, idx) => <li key={`${item.url}-${item.favlistTitle}-${idx}`}>
        <h3 className="topic-title"><a href={item.url} target="_blank" rel="noreferrer">{item.title}</a></h3>
        <div className="inline">
          {item.favlistTitle && <span className="tag">{item.favlistTitle}</span>}
          <small className="muted">{item.authorName || '知乎答主'} · {item.likeCount} 喜欢</small>
        </div>
        {item.summary && <p className="muted">{shortExcerpt(item.summary)}</p>}
        <button type="button" className="button ghost align-start" onClick={() => onOpenDraft({
          title: item.title,
          comments: [{
            id: 'favorite-' + idx + '-' + Date.now(),
            author: item.authorName || '知乎答主',
            text: [item.title, item.summary].filter(Boolean).join('\n'),
            likes: item.likeCount,
            sourceKind: 'zhihu_search',
            title: item.title,
            url: item.url,
          }],
          sourceNote: '知乎收藏 · ' + item.title,
        })}>转去草稿台</button>
      </li>)}
    </ul> : <p className="muted">暂无收藏内容。</p>}
  </>;
}
