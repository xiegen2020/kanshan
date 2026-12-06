import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Ban,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FilePlus2,
  FileText,
  Flame,
  History,
  Image as ImageIcon,
  PenLine,
  Pin,
  Plus,
  RotateCcw,
  Save,
  ScanText,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {
  CleanDraftFormatMode,
  CrossPostPlatform,
  CrossPostResultDTO,
  DraftFramework,
  DraftResearchSource,
  DraftReviewDTO,
  DraftStatus,
  FullDraftDTO,
  HotTopicSummaryDTO,
  MaterialDTO,
  MaterialSourceKind,
  StyleCardDTO,
  WritingProfileDTO,
  ZhihuDigestDTO,
} from '../../shared/apiTypes';
import { api, assetUrl, copyText, downloadImageUrl, downloadTextFile, errorMessage } from '../lib/api';

export type DraftSeed = {
  title?: string;
  thesis?: string;
  comments?: Array<{
    id: string;
    author: string;
    text: string;
    likes?: number;
    sourceKind?: MaterialSourceKind;
    title?: string;
    url?: string;
  }>;
  angle?: string;
  sourceNote?: string;
  digest?: ZhihuDigestDTO;
};

const DEFAULT_QUESTIONS = [
  '你在这件事上的真实立场是什么？有没有过动摇？',
  '你亲身经历过的一个具体场景（时间/地点/数字）？',
  '你最想说服的读者是谁？他现在相信什么？',
  '有没有不能写的：公司、人物、客户、数字？',
  '你希望读者读完做什么？',
];

const FRAMEWORK_OPTIONS: ReadonlyArray<{ id: DraftFramework; label: string; hint: string }> = [
  { id: 'viewpoint', label: '观点交锋', hint: '主张 → 证据 → 最强反方 → 边界' },
  { id: 'retrospective', label: '亲历复盘', hint: '场景 → 做法 → 偏差 → 经验' },
  { id: 'comparison', label: '决策对比', hint: '标准 → 两方证据 → 适用人群 → 结论' },
  { id: 'checklist', label: '避坑清单', hint: '问题 → 关键做法 → 失败信号 → 边界' },
];

const RESEARCH_SOURCES: ReadonlyArray<{ id: DraftResearchSource; label: string }> = [
  { id: 'zhihu', label: '知乎高赞' },
  { id: 'zhida', label: '知乎直答' },
  { id: 'local', label: '本地笔记与记忆' },
  { id: 'basket', label: '囤料篮' },
];

const SOURCE_KIND_LABELS: Record<MaterialSourceKind, string> = {
  comment: '读者评论',
  zhihu_search: '知乎搜索',
  zhihu_answer: '知乎直答',
  hot_ref: '热榜高赞',
  local_note: '本地笔记',
  basket: '囤料篮',
  user_thesis: '作者观点',
  paste: '粘贴素材',
};

const STATUS_OPTIONS: ReadonlyArray<{ id: DraftStatus; label: string; cls: string }> = [
  { id: 'researching', label: '调研中', cls: 'tag' },
  { id: 'drafting', label: '起草中', cls: 'tag accent' },
  { id: 'reviewed', label: '已审稿', cls: 'tag warning' },
  { id: 'finalized', label: '已定稿', cls: 'tag success' },
];

const CROSS_POST_PLATFORMS: ReadonlyArray<{ id: CrossPostPlatform; label: string }> = [
  { id: 'wechat', label: '转公众号' },
  { id: 'xiaohongshu', label: '转小红书' },
  { id: 'jike', label: '转即刻' },
];

const SCOPE_LABELS: Record<string, string> = {
  global: '全局',
  viewpoint: '观点交锋',
  retrospective: '亲历复盘',
  comparison: '决策对比',
  checklist: '避坑清单',
};

const SCORE_LABELS: ReadonlyArray<{ key: keyof DraftReviewDTO['scores']; label: string }> = [
  { key: 'accuracy', label: '准确' },
  { key: 'viewpoint', label: '观点' },
  { key: 'usefulness', label: '有用' },
  { key: 'voice', label: '合声' },
  { key: 'readability', label: '好读' },
];

const timeFmt = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

type Analysis = Awaited<ReturnType<typeof api.analyzeDraftMaterials>>;
type DraftSources = { materials: MaterialDTO[]; oralAnswers: Record<string, string>; styleCard?: StyleCardDTO };
type MarkdownNode = {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  data?: { hName: string; hProperties: { className: string[] } };
};
type DiffLine = { type: 'same' | 'add' | 'remove'; text: string };

function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix
    && suffix < b.length - prefix
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }
  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const out: DiffLine[] = a.slice(0, prefix).map((text) => ({ type: 'same', text }));

  if (midA.length * midB.length > 40_000) {
    for (const text of midA) out.push({ type: 'remove', text });
    for (const text of midB) out.push({ type: 'add', text });
  } else {
    const dp: number[][] = Array.from({ length: midA.length + 1 }, () => Array<number>(midB.length + 1).fill(0));
    for (let i = midA.length - 1; i >= 0; i--) {
      for (let j = midB.length - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < midA.length && j < midB.length) {
      if (midA[i] === midB[j]) {
        out.push({ type: 'same', text: midA[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ type: 'remove', text: midA[i] });
        i++;
      } else {
        out.push({ type: 'add', text: midB[j] });
        j++;
      }
    }
    while (i < midA.length) out.push({ type: 'remove', text: midA[i++] });
    while (j < midB.length) out.push({ type: 'add', text: midB[j++] });
  }

  for (const text of a.slice(a.length - suffix)) out.push({ type: 'same', text });
  return out;
}

function stripCitationsLocally(markdown: string): string {
  return markdown
    .replace(/[ \t]*\[(?:[cu]\d+)\]/gi, '')
    .replace(/[ \t]+([。！？，；：,.!?;:])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim() + '\n';
}

function remarkCitations() {
  function decorate(node: MarkdownNode): void {
    if (['link', 'linkReference', 'image', 'imageReference'].includes(node.type)) return;
    node.children = node.children?.flatMap((child) => {
      if (child.type !== 'text' || !child.value) {
        decorate(child);
        return [child];
      }
      return child.value.split(/(\[[cu]\d+\])/gi).filter(Boolean).map((part) => {
        if (/^\[c\d+\]$/i.test(part)) {
          return { type: 'citation', children: [{ type: 'text', value: part }], data: { hName: 'span', hProperties: { className: ['citation'] } } };
        }
        if (/^\[u\d+\]$/i.test(part)) {
          return {
            type: 'citation',
            children: [{ type: 'text', value: part }],
            data: { hName: 'span', hProperties: { className: ['citation', 'user-citation'] } },
          };
        }
        return { type: 'text', value: part };
      });
    });
  }
  return decorate;
}

function MarkdownPreview({ markdown }: { markdown: string }) {
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm, remarkCitations]}>{markdown}</ReactMarkdown></div>;
}

function Citation({ id }: { id: string }) {
  return <span className={id.toLowerCase().startsWith('u') ? 'citation user-citation' : 'citation'}>[{id}]</span>;
}

function ReviewSummaryCard({
  review,
  framework,
  pending,
  onReview,
}: {
  review: DraftReviewDTO;
  framework?: DraftFramework;
  pending: boolean;
  onReview: () => void;
}) {
  const fwLabel = FRAMEWORK_OPTIONS.find((item) => item.id === framework)?.label;
  const statusTag = review.decision === 'pass'
    ? <span className="tag success"><CheckCircle2 size={13} />五维通过 · {review.averageScore}/5</span>
    : review.decision === 'revised'
      ? <span className="tag accent"><Sparkles size={13} />已自动修补 · {review.averageScore}/5</span>
      : <span className="tag warning"><ShieldAlert size={13} />建议复核 · {review.averageScore}/5</span>;

  return (
    <section className="inset-card stack draft-review-card" aria-label="五维审稿体检">
      <div className="section-header">
        <div className="inline">
          {statusTag}
          {fwLabel && <span className="tag">{fwLabel}</span>}
          {review.privacyAlerts.length === 0
            ? <span className="tag success"><ShieldCheck size={13} />隐私红线安全</span>
            : <span className="tag warning"><ShieldAlert size={13} />命中保密词</span>}
        </div>
        <button type="button" className="button ghost" disabled={pending} onClick={onReview}>
          <Sparkles size={14} />五维复审修补
        </button>
      </div>
      <div className="draft-score-grid">
        {SCORE_LABELS.map(({ key, label }) => (
          <div className="draft-score-pill" key={key}>
            <span>{label}</span>
            <strong>{review.scores[key]}/5</strong>
          </div>
        ))}
      </div>
      {Boolean(review.revisedSectionIndexes.length) && (
        <p className="muted">
          已自动修补第 {review.revisedSectionIndexes.map((idx) => idx + 1).join('、')} 节（{review.source === 'llm' ? '编辑模型 + 规则' : '本地规则'}）。
        </p>
      )}
      {Boolean(review.blockers.length) && (
        <div className="feedback error" role="alert">
          <strong>阻断项</strong>
          <ul>{review.blockers.map((item, idx) => <li key={idx}>{item}</li>)}</ul>
        </div>
      )}
      {Boolean(review.aiStyleHints.length) && (
        <div className="feedback warning">
          <strong>AI 味句式提示</strong>
          <ul>{review.aiStyleHints.map((item, idx) => <li key={idx}>{item}</li>)}</ul>
        </div>
      )}
      {Boolean(review.suggestions.length) && (
        <details className="disclosures">
          <summary>编辑建议（{review.suggestions.length}）</summary>
          <ul className="bullet-list">{review.suggestions.map((item, idx) => <li key={idx}>{item}</li>)}</ul>
        </details>
      )}
    </section>
  );
}

export function DraftView({ seed, focusDraft }: { seed?: DraftSeed; focusDraft?: { id: number; draftId: string } }) {
  const [title, setTitle] = useState(seed?.title ?? seed?.angle ?? '');
  const [thesis, setThesis] = useState(seed?.thesis ?? '');
  const [selectedSources, setSelectedSources] = useState<DraftResearchSource[]>(['zhihu', 'zhida', 'local', 'basket']);
  const [hotList, setHotList] = useState<HotTopicSummaryDTO[]>();
  const [hotOpen, setHotOpen] = useState(false);
  const [researchDigest, setResearchDigest] = useState<ZhihuDigestDTO>();
  const [dynamicQuestions, setDynamicQuestions] = useState<string[]>();
  const [raw, setRaw] = useState('');
  const [appendPaste, setAppendPaste] = useState(true);
  const [analysis, setAnalysis] = useState<Analysis>();
  const [framework, setFramework] = useState<DraftFramework | ''>('');
  const [outline, setOutline] = useState<string[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [samples, setSamples] = useState(['', '', '']);
  const [styleCard, setStyleCard] = useState<StyleCardDTO>();
  const [profile, setProfile] = useState<WritingProfileDTO>();
  const [draft, setDraft] = useState<FullDraftDTO>();
  const [liveSectionIndex, setLiveSectionIndex] = useState<number | null>(null);
  const [crossPosts, setCrossPosts] = useState<Partial<Record<CrossPostPlatform, CrossPostResultDTO>>>({});
  const [activePlatform, setActivePlatform] = useState<CrossPostPlatform>('xiaohongshu');
  const [coverRatio, setCoverRatio] = useState<'16:9' | '3:4'>('16:9');
  const [instructions, setInstructions] = useState<Record<number, string>>({});
  const [globalInstruction, setGlobalInstruction] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [editingSection, setEditingSection] = useState<{ index: number; heading: string; content: string } | null>(null);
  const [compareRevisionId, setCompareRevisionId] = useState<string | null>(null);
  const [preview, setPreview] = useState<'sections' | 'markdown' | 'clean'>('sections');
  const [pendingSeed, setPendingSeed] = useState<DraftSeed | null>(null);
  const [saved, setSaved] = useState<FullDraftDTO[]>();
  const [pending, setPending] = useState('');
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  const revision = useRef(0);
  const busy = useRef(false);
  const sources = useRef(new Map<string, DraftSources>());
  const drawer = useRef<HTMLDialogElement>(null);
  const savedButton = useRef<HTMLButtonElement>(null);
  const previewRef = useRef<HTMLElement>(null);
  const activeDraftIdRef = useRef<string | undefined>(undefined);
  const hasActiveWorkRef = useRef(false);
  const localSaveUntilRef = useRef(0);
  const liveFlashTimer = useRef<number | undefined>(undefined);

  activeDraftIdRef.current = draft?.id;
  hasActiveWorkRef.current = Boolean(draft || analysis?.materials.length || title.trim() || thesis.trim());

  const activeQuestions = dynamicQuestions?.length === 5 ? dynamicQuestions : DEFAULT_QUESTIONS;
  const activeMaterials = analysis?.materials ?? draft?.materials ?? [];

  function markLocalSave() {
    localSaveUntilRef.current = Date.now() + 1500;
  }

  function applySavedDraft(item: FullDraftDTO, note?: string) {
    setDraft(item);
    setTitle(item.title);
    setThesis(item.thesis ?? '');
    setResearchDigest(item.researchSummary);
    setDynamicQuestions(item.dynamicQuestions?.length === 5 ? item.dynamicQuestions : undefined);
    setAnalysis({
      materials: item.materials ?? [],
      viewpointCards: item.viewpointCards ?? [],
      conflicts: item.conflicts ?? [],
      suggestedOutline: item.outline,
      recommendedFramework: item.brief?.framework,
      dynamicQuestions: item.dynamicQuestions,
    });
    setCrossPosts(item.crossPosts ?? {});
    const existingPlatform = (['xiaohongshu', 'wechat', 'jike'] as CrossPostPlatform[]).find((p) => item.crossPosts?.[p]);
    if (existingPlatform) setActivePlatform(existingPlatform);
    setOutline(item.outline);
    setAnswers(item.oralAnswers ?? {});
    if (item.styleCard) setStyleCard(item.styleCard);
    if (item.brief?.framework) setFramework(item.brief.framework);
    if (item.materials?.length || item.oralAnswers || item.styleCard) {
      sources.current.set(item.id, {
        materials: item.materials ?? [],
        oralAnswers: item.oralAnswers ?? {},
        styleCard: item.styleCard,
      });
    }
    setEditingTitle(false);
    setEditingSection(null);
    setCompareRevisionId(null);
    setInstructions({});
    if (note) setFeedback(note);
  }

  function resetWorkspace(nextTitle = '', nextThesis = '') {
    revision.current++;
    busy.current = false;
    setTitle(nextTitle);
    setThesis(nextThesis);
    setRaw('');
    setResearchDigest(undefined);
    setDynamicQuestions(undefined);
    setAnalysis(undefined);
    setFramework('');
    setOutline([]);
    setAnswers({});
    setDraft(undefined);
    setCrossPosts({});
    setInstructions({});
    setGlobalInstruction('');
    setEditingTitle(false);
    setEditingSection(null);
    setCompareRevisionId(null);
    setPreview('sections');
    setPendingSeed(null);
    setPending('');
    setFeedback('');
    setError('');
  }

  function syncWritingProfile(fw?: DraftFramework | '') {
    void api.getWritingProfile(fw || undefined).then((next) => {
      setProfile(next);
      if (next.styleCard) setStyleCard((prev) => prev ?? next.styleCard);
    }).catch(() => {});
  }

  function revealPreviewSection(scrollToLiveSection = false) {
    const workspace = previewRef.current?.closest('.workspace');
    if (workspace) workspace.scrollTo({ top: 0, behavior: 'smooth' });
    const panel = previewRef.current;
    if (!panel) return;
    if (scrollToLiveSection) {
      window.requestAnimationFrame(() => {
        const liveCard = panel.querySelector<HTMLElement>('.draft-section-live');
        if (liveCard) {
          panel.scrollTo({ top: Math.max(0, liveCard.offsetTop - 96), behavior: 'smooth' });
        }
      });
    } else {
      panel.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  useEffect(() => {
    syncWritingProfile();
    const off = api.onAppEvent((ev) => {
      if (ev === 'writing-profile:changed') {
        syncWritingProfile();
        return;
      }
      if (ev !== 'draft:saved') return;
      if (Date.now() < localSaveUntilRef.current) return;
      void api.listDrafts().then((list) => {
        if (!list.length) return;
        const target = list.find((item) => item.id === activeDraftIdRef.current) ?? list[0];
        applySavedDraft(target, '刘看山已将对话/通话口述实时写入草稿，并保留原文引用出处。');
        setLiveSectionIndex(0);
        window.clearTimeout(liveFlashTimer.current);
        liveFlashTimer.current = window.setTimeout(() => setLiveSectionIndex(null), 7000);
        revealPreviewSection(true);
      }).catch(() => {});
    });
    return () => {
      window.clearTimeout(liveFlashTimer.current);
      off();
    };
  }, []);

  useEffect(() => {
    if (!focusDraft) return;
    let cancelled = false;
    void api.listDrafts().then((list) => {
      if (cancelled || !list.length) return;
      const target = list.find((item) => item.id === focusDraft.draftId) ?? list[0];
      applySavedDraft(target, '通话连线中：右侧草稿会随口述实时更新，并保留原文引用。');
      revealPreviewSection(false);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [focusDraft]);

  function applySeedAsNew(incoming: DraftSeed) {
    resetWorkspace(incoming.title ?? incoming.angle ?? '', incoming.thesis ?? '');
    if (incoming.digest) setResearchDigest(incoming.digest);
    if (incoming.comments?.length) {
      analyzeMaterialsInput(incoming.comments, {
        append: false,
        title: incoming.title ?? incoming.angle,
        thesis: incoming.thesis,
        sourceLabel: incoming.sourceNote,
        initializeOutline: true,
      });
    } else if (incoming.sourceNote) {
      setFeedback(`已带入选题：${incoming.sourceNote}。可点「一键收集资料」补齐知乎与本地佐证。`);
    }
  }

  function appendSeedToCurrent(incoming: DraftSeed) {
    setPendingSeed(null);
    if (!title.trim() && (incoming.title || incoming.angle)) setTitle(incoming.title ?? incoming.angle ?? '');
    if (!thesis.trim() && incoming.thesis) setThesis(incoming.thesis);
    if (incoming.digest && !researchDigest) setResearchDigest(incoming.digest);
    if (incoming.comments?.length) {
      analyzeMaterialsInput(incoming.comments, {
        append: true,
        title: title.trim() || incoming.title || incoming.angle,
        thesis: thesis.trim() || incoming.thesis,
        sourceLabel: incoming.sourceNote,
        initializeOutline: !outline.length,
      });
    } else {
      setFeedback('已将选题信息并入当前草稿。');
    }
  }

  useEffect(() => {
    if (seed) {
      if (hasActiveWorkRef.current) {
        setPendingSeed(seed);
        return;
      }
      applySeedAsNew(seed);
      return;
    }
    if (!activeDraftIdRef.current) {
      let cancelled = false;
      void api.listDrafts().then((list) => {
        if (!cancelled && list.length && !activeDraftIdRef.current) {
          applySavedDraft(list[0]);
        }
      }).catch(() => {});
      return () => {
        cancelled = true;
      };
    }
  }, [seed]);

  async function run(label: string, action: (isCurrent: () => boolean) => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    const request = revision.current;
    const isCurrent = () => request === revision.current;
    setPending(label);
    setFeedback('');
    setError('');
    try {
      await action(isCurrent);
    } catch (cause) {
      if (isCurrent()) setError(errorMessage(cause));
    } finally {
      if (isCurrent()) {
        busy.current = false;
        setPending('');
      }
    }
  }

  function analyzeMaterialsInput(
    comments: Array<{
      id: string;
      author: string;
      text: string;
      likes?: number;
      sourceKind?: MaterialSourceKind;
      title?: string;
      url?: string;
    }>,
    opts: { append?: boolean; title?: string; thesis?: string; sourceLabel?: string; initializeOutline?: boolean } = {},
  ) {
    void run(opts.append ? '正在追加并分析素材…' : '正在分析素材…', async (isCurrent) => {
      const result = await api.analyzeDraftMaterials(comments, {
        existingMaterials: opts.append ? activeMaterials : undefined,
        append: opts.append,
        title: opts.title ?? (title.trim() || undefined),
        thesis: opts.thesis ?? (thesis.trim() || undefined),
      });
      if (!isCurrent()) return;
      setAnalysis(result);
      if (result.recommendedFramework && !framework) setFramework(result.recommendedFramework);
      if (result.dynamicQuestions?.length === 5) setDynamicQuestions(result.dynamicQuestions);
      if (opts.initializeOutline || !outline.length) setOutline(result.suggestedOutline);
      setFeedback([
        opts.sourceLabel,
        result.materials.length
          ? `素材池共 ${result.materials.length} 条，已提炼 ${result.viewpointCards.length} 张观点卡。`
          : '没有筛出可引用素材，可直接用你的观点与亲身经历起草。',
      ].filter(Boolean).join(' · '));
    });
  }

  function analyzeFromSource(source: 'account' | 'paste') {
    void run('正在分析素材…', async (isCurrent) => {
      const fetched = source === 'account'
        ? await api.fetchComments({ limit: 8 })
        : await api.pasteComments(raw.trim());
      if (!isCurrent()) return;
      const comments = fetched.comments.map(({ id, author, rawText, likes }) => ({
        id,
        author,
        text: rawText,
        likes,
        sourceKind: (source === 'paste' ? 'paste' : 'comment') as MaterialSourceKind,
      }));
      const append = source === 'paste' && appendPaste && activeMaterials.length > 0;
      const result = await api.analyzeDraftMaterials(comments, {
        existingMaterials: append ? activeMaterials : undefined,
        append,
        title: title.trim() || undefined,
        thesis: thesis.trim() || undefined,
      });
      if (!isCurrent()) return;
      setAnalysis(result);
      if (result.recommendedFramework && !framework) setFramework(result.recommendedFramework);
      if (result.dynamicQuestions?.length === 5) setDynamicQuestions(result.dynamicQuestions);
      if (!outline.length) setOutline(result.suggestedOutline);
      if (source === 'paste') setRaw('');
      setFeedback([
        fetched.sourceLabel,
        result.materials.length ? `已入池 ${result.materials.length} 条素材。` : '未筛出可用素材，可直接按观点起草。',
      ].filter(Boolean).join(' · '));
    });
  }

  function runResearch(append: boolean, overrideTopic?: string, overrideThesis?: string) {
    const topicVal = (overrideTopic ?? title).trim();
    const thesisVal = (overrideThesis ?? thesis).trim();
    if (!topicVal && !thesisVal) {
      setError('请先输入选题标题或你的核心观点，再开始收集资料。');
      return;
    }
    void run(append ? '正在追加多源调研资料…' : '正在并行收集知乎与本地资料…', async (isCurrent) => {
      const res = await api.researchDraftTopic({
        topic: topicVal || undefined,
        thesis: thesisVal || undefined,
        sources: selectedSources.length ? selectedSources : ['zhihu', 'zhida', 'local', 'basket'],
        existingMaterials: append ? activeMaterials : undefined,
        maxItems: 12,
      });
      if (!isCurrent()) return;
      if (!title.trim()) setTitle(res.query);
      setAnalysis({
        materials: res.materials,
        viewpointCards: res.viewpointCards,
        conflicts: res.conflicts,
        suggestedOutline: res.suggestedOutline,
        recommendedFramework: res.recommendedFramework,
        dynamicQuestions: res.dynamicQuestions,
      });
      setResearchDigest(res.digest);
      setDynamicQuestions(res.dynamicQuestions);
      if (!framework) setFramework(res.recommendedFramework);
      if (!append || !outline.length) setOutline(res.suggestedOutline);
      const summary = [
        `知乎 ${res.sourceCounts.zhihu}`,
        `直答 ${res.sourceCounts.zhida}`,
        `本地 ${res.sourceCounts.local}`,
        `囤料篮 ${res.sourceCounts.basket}`,
      ].join(' · ');
      const warnSuffix = res.warnings.length ? `（部分来源降级：${res.warnings[0]}）` : '';
      setFeedback(`调研完成：新增 ${res.addedCount} 条，当前证据池 ${res.materials.length} 条（${summary}）${warnSuffix}`);
    });
  }

  function loadHotCandidates() {
    setHotOpen(true);
    void run('正在拉取今日热榜候选…', async (isCurrent) => {
      const list = await api.fetchHotTopicList({
        keywords: title.trim() ? title.trim().split(/[\s,，、]+/).filter(Boolean) : undefined,
        limit: 8,
      });
      if (isCurrent()) {
        setHotList(list);
        setFeedback(`已拉取 ${list.length} 条热榜候选，点任一条即可直接立题并调研。`);
      }
    });
  }

  function pickHotTopic(item: HotTopicSummaryDTO) {
    setTitle(item.title);
    if (!thesis.trim() && item.summary) setThesis(item.summary.slice(0, 120));
    setHotOpen(false);
    runResearch(false, item.title, thesis.trim() || item.summary.slice(0, 120));
  }

  function toggleResearchSource(src: DraftResearchSource) {
    setSelectedSources((prev) =>
      prev.includes(src) ? (prev.length > 1 ? prev.filter((item) => item !== src) : prev) : [...prev, src],
    );
  }

  function removeMaterial(cid: string) {
    if (!analysis) return;
    const nextMaterials = analysis.materials.filter((m) => m.cid !== cid);
    const nextCards = analysis.viewpointCards.filter((c) => c.cid !== cid);
    const nextConflicts = analysis.conflicts.filter((c) => c.sideA.cid !== cid && c.sideB.cid !== cid);
    setAnalysis({ ...analysis, materials: nextMaterials, viewpointCards: nextCards, conflicts: nextConflicts });
    setFeedback(`已从当前证据池移出 [${cid}]。`);
  }

  function moveOutline(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= outline.length) return;
    const next = [...outline];
    [next[index], next[target]] = [next[target], next[index]];
    setOutline(next);
  }

  function extractStyle() {
    void run('正在提取并保存风格卡…', async (isCurrent) => {
      const next = await api.extractStyleCard(samples.map((sample) => sample.trim()).filter(Boolean));
      if (isCurrent()) {
        setStyleCard(next);
        syncWritingProfile(framework);
        setFeedback('风格卡已提取并持久化保存（仅学习节奏与表达，不复用旧文经历）。');
      }
    });
  }

  function removeSavedStyle() {
    void run('正在清除风格卡…', async (isCurrent) => {
      const next = await api.clearSavedStyleCard();
      if (isCurrent()) {
        setStyleCard(undefined);
        setProfile(next);
        setFeedback('已清除默认风格卡。');
      }
    });
  }

  function toggleRuleConfirm(ruleId: string, confirmed: boolean) {
    void run(confirmed ? '正在设为长期写作规则…' : '正在降回软参考…', async (isCurrent) => {
      const next = await api.confirmWritingRule(ruleId, confirmed);
      if (isCurrent()) {
        setProfile(next);
        setFeedback(confirmed ? '已设为长期规则，下次起草自动生效。' : '已降回软参考。');
      }
    });
  }

  function muteRule(ruleId: string) {
    void run('正在静音该偏好…', async (isCurrent) => {
      const next = await api.muteWritingRule(ruleId);
      if (isCurrent()) {
        setProfile(next);
        setFeedback('已静音这条写作习惯，刘看山以后不再沿用。');
      }
    });
  }

  function generate() {
    const effectiveTitle = title.trim() || thesis.trim().slice(0, 28);
    if (!effectiveTitle) {
      setError('请先填写标题或你的核心观点。');
      return;
    }
    void run('正在分节起草并执行五维自检…', async (isCurrent) => {
      const normalizedAnswers = Object.fromEntries(
        Object.entries(answers).map(([question, value]) => [question, value.trim()]),
      );
      const context: DraftSources = {
        materials: activeMaterials,
        oralAnswers: normalizedAnswers,
        styleCard,
      };
      markLocalSave();
      const next = await api.generateDraft({
        title: effectiveTitle,
        outline: outline.map((heading) => heading.trim()).filter(Boolean),
        conflicts: analysis?.conflicts,
        viewpointCards: analysis?.viewpointCards,
        ...(framework ? { framework } : {}),
        ...(thesis.trim() ? { thesis: thesis.trim() } : {}),
        ...(researchDigest ? { researchSummary: researchDigest } : {}),
        ...(dynamicQuestions ? { dynamicQuestions } : {}),
        ...context,
      });
      sources.current.set(next.id, {
        materials: next.materials ?? context.materials,
        oralAnswers: next.oralAnswers ?? context.oralAnswers,
        styleCard: next.styleCard ?? context.styleCard,
      });
      if (!isCurrent()) return;
      applySavedDraft(
        next,
        next.review?.revisedSectionIndexes.length
          ? `起草完成，已自动修补第 ${next.review.revisedSectionIndexes.map((i) => i + 1).join('、')} 节。`
          : '分节起草完成，可直接手工微调或按节指令改写。',
      );
      setPreview('sections');
    });
  }

  function resolveContext(target: FullDraftDTO): DraftSources {
    const known = sources.current.get(target.id);
    if (known) return known;
    const materials = target.materials?.length ? target.materials : activeMaterials;
    const oralAnswers = target.oralAnswers && Object.keys(target.oralAnswers).length
      ? target.oralAnswers
      : Object.fromEntries(Object.entries(answers).map(([q, v]) => [q, v.trim()]));
    return { materials, oralAnswers, styleCard: target.styleCard ?? styleCard };
  }

  function rewrite(sectionIndex: number) {
    if (!draft) return;
    const instruction = instructions[sectionIndex]?.trim();
    if (!instruction) return;
    const context = resolveContext(draft);
    void run('正在改写这一节…', async (isCurrent) => {
      markLocalSave();
      const next = await api.rewriteDraftSection({ draft, sectionIndex, instruction, ...context });
      if (isCurrent()) {
        sources.current.set(next.id, context);
        applySavedDraft(next, '这一节已更新并保留历史快照，改稿偏好已同步记录。');
        setInstructions((current) => ({ ...current, [sectionIndex]: '' }));
        syncWritingProfile(next.brief?.framework ?? framework);
      }
    });
  }

  function runGlobalRevise() {
    if (!draft || !globalInstruction.trim()) return;
    const context = resolveContext(draft);
    void run('正在整篇修订并保存快照…', async (isCurrent) => {
      markLocalSave();
      const next = await api.reviseDraftGlobally({
        draft,
        instruction: globalInstruction.trim(),
        ...context,
      });
      if (isCurrent()) {
        sources.current.set(next.id, context);
        applySavedDraft(next, '整篇修订已完成，旧版已收入版本历史随时可回退。');
        setGlobalInstruction('');
        syncWritingProfile(next.brief?.framework ?? framework);
      }
    });
  }

  function saveManualSections(
    nextTitle: string,
    nextSections: Array<{ index?: number; heading: string; content: string }>,
    label: string,
    learnFromDiff = true,
  ) {
    if (!draft) return;
    const context = resolveContext(draft);
    void run('正在保存手工修改并重新体检…', async (isCurrent) => {
      markLocalSave();
      const next = await api.saveManualDraftEdit({
        draft,
        title: nextTitle,
        sections: nextSections,
        ...context,
        label,
        learnFromDiff,
      });
      if (isCurrent()) {
        sources.current.set(next.id, context);
        applySavedDraft(next, '手工修改已保存（旧版已留快照，改稿风格差异已自动学习）。');
        syncWritingProfile(next.brief?.framework ?? framework);
      }
    });
  }

  function saveTitleEdit() {
    if (!draft || !titleDraft.trim()) return;
    saveManualSections(
      titleDraft.trim(),
      draft.sections.map((s) => ({ index: s.index, heading: s.heading, content: s.content })),
      '修改标题',
      false,
    );
  }

  function saveSectionEdit() {
    if (!draft || !editingSection) return;
    const nextSections = draft.sections.map((s) =>
      s.index === editingSection.index
        ? { index: s.index, heading: editingSection.heading.trim() || s.heading, content: editingSection.content }
        : { index: s.index, heading: s.heading, content: s.content },
    );
    saveManualSections(draft.title, nextSections, `手工精修第 ${editingSection.index + 1} 节`, true);
  }

  function moveDraftSection(index: number, delta: -1 | 1) {
    if (!draft) return;
    const target = index + delta;
    if (target < 0 || target >= draft.sections.length) return;
    const next = draft.sections.map((s) => ({ heading: s.heading, content: s.content }));
    [next[index], next[target]] = [next[target], next[index]];
    saveManualSections(draft.title, next, '调整章节顺序', false);
  }

  function deleteDraftSection(index: number) {
    if (!draft || draft.sections.length <= 1) {
      setError('至少保留一个章节。');
      return;
    }
    const next = draft.sections
      .filter((s) => s.index !== index)
      .map((s) => ({ heading: s.heading, content: s.content }));
    saveManualSections(draft.title, next, `删除第 ${index + 1} 节`, false);
  }

  function addDraftSection() {
    if (!draft) return;
    const nextIndex = draft.sections.length;
    const next = [
      ...draft.sections.map((s) => ({ heading: s.heading, content: s.content })),
      { heading: `补充一节`, content: '在这里补写你的判断、细节或适用边界。' },
    ];
    saveManualSections(draft.title, next, `新增第 ${nextIndex + 1} 节`, false);
  }

  function restoreRevision(revisionId: string) {
    if (!draft) return;
    void run('正在回退到历史版本…', async (isCurrent) => {
      markLocalSave();
      const next = await api.restoreDraftRevision(draft.id, revisionId);
      if (isCurrent()) {
        applySavedDraft(next, '已回退到所选历史版本（回退前状态也已自动归档）。');
      }
    });
  }

  function runReview() {
    if (!draft) return;
    const context = resolveContext(draft);
    void run('正在执行五维审稿与修补…', async (isCurrent) => {
      markLocalSave();
      const next = await api.reviewDraft({ draft, ...context, autoPolish: true });
      if (isCurrent()) {
        sources.current.set(next.id, context);
        applySavedDraft(
          next,
          next.review?.revisedSectionIndexes.length
            ? `复审完成，已修补第 ${next.review.revisedSectionIndexes.map((i) => i + 1).join('、')} 节。`
            : '五维复审已完成。',
        );
      }
    });
  }

  function changeDraftStatus(nextStatus: DraftStatus) {
    if (!draft) return;
    void run('正在更新草稿状态…', async (isCurrent) => {
      markLocalSave();
      const next = await api.updateDraftStatus(draft.id, nextStatus);
      if (isCurrent()) {
        applySavedDraft(next, `状态已切换为「${STATUS_OPTIONS.find((s) => s.id === nextStatus)?.label ?? nextStatus}」。`);
      }
    });
  }

  function copyFormattedDraft(mode: CleanDraftFormatMode) {
    if (!draft) return;
    const labels: Record<CleanDraftFormatMode, string> = {
      clean: '纯净知乎成稿（已去 [cXX]/[uXX]）',
      footnotes: '带参考尾注成稿',
      raw: '含出处锚点原稿',
    };
    void run(`正在排版并复制${labels[mode]}…`, async (isCurrent) => {
      const formatted = await api.formatDraftForPublish({ draft, mode });
      await copyText(formatted.markdown);
      if (isCurrent()) setFeedback(`${labels[mode]}已复制到剪贴板，发布权 100% 在你。`);
    });
  }

  function downloadDraftMarkdown(mode: CleanDraftFormatMode) {
    if (!draft) return;
    void run('正在导出单篇 Markdown…', async (isCurrent) => {
      const formatted = await api.formatDraftForPublish({ draft, mode });
      const safeName = (draft.title || '知乎草稿').replace(/[<>:"/\\|?*]+/g, '-').slice(0, 40);
      downloadTextFile(`${safeName}${mode === 'footnotes' ? '-带尾注' : ''}.md`, formatted.markdown);
      if (isCurrent()) setFeedback(`已下载 ${safeName}.md。`);
    });
  }

  function generateCover() {
    if (!draft && !title.trim()) return;
    void run(`正在绘制 ${coverRatio} 文章封面图…`, async (isCurrent) => {
      markLocalSave();
      const cover = await api.generateDraftCover({
        draft,
        draftId: draft?.id,
        title: draft?.title ?? title.trim(),
        thesis: thesis.trim() || draft?.thesis || draft?.brief?.thesis,
        ratio: coverRatio,
      });
      if (isCurrent()) {
        if (draft) setDraft({ ...draft, cover });
        setFeedback(`封面图已生成（${cover.source === 'seedream' ? 'Seedream 高清图' : '编辑风 SVG 封面'}）并持久化绑定到草稿。`);
      }
    });
  }

  function runCrossPost(platform: CrossPostPlatform) {
    if (!draft) return;
    setActivePlatform(platform);
    const label = CROSS_POST_PLATFORMS.find((p) => p.id === platform)?.label ?? '多平台改写';
    void run(`正在${label}并过双质量门…`, async (isCurrent) => {
      markLocalSave();
      const res = await api.crossPostDraft({ draft, platform });
      if (isCurrent()) {
        setCrossPosts((prev) => ({ ...prev, [platform]: res }));
        setDraft((prev) => (prev ? { ...prev, crossPosts: { ...(prev.crossPosts ?? {}), [platform]: res } } : prev));
        setFeedback(`${res.platformLabel}改写完成并已持久化保存（相似度 ${Math.round(res.similarity * 100)}%）。`);
      }
    });
  }

  function showSaved() {
    setSaved(undefined);
    drawer.current?.showModal();
    void run('正在读取草稿…', async (isCurrent) => {
      try {
        const next = await api.listDrafts();
        if (isCurrent()) setSaved(next);
      } catch (cause) {
        if (isCurrent()) {
          drawer.current?.close();
          throw cause;
        }
      }
    });
  }

  function openSaved(item: FullDraftDTO) {
    applySavedDraft(item, '已打开保存的草稿（素材池、五问口述、版本历史、封面与改写稿已同步恢复）。');
    drawer.current?.close();
  }

  function removeSavedDraft(id: string) {
    void run('正在删除草稿…', async (isCurrent) => {
      const ok = await api.deleteDraft(id);
      if (!isCurrent()) return;
      if (ok) {
        setSaved((prev) => prev?.filter((item) => item.id !== id));
        if (draft?.id === id) resetWorkspace();
        setFeedback('草稿已删除。');
      }
    });
  }

  const comparedRevision = useMemo(
    () => (compareRevisionId && draft?.revisions ? draft.revisions.find((r) => r.id === compareRevisionId) ?? null : null),
    [compareRevisionId, draft?.revisions],
  );
  const diffLines = useMemo(
    () => (comparedRevision && draft ? computeLineDiff(comparedRevision.markdown, draft.markdown) : []),
    [comparedRevision, draft],
  );
  const cleanPreviewMarkdown = useMemo(() => (draft ? stripCitationsLocally(draft.markdown) : ''), [draft]);

  const currentStatus: DraftStatus = draft?.status ?? (draft ? 'drafting' : 'researching');
  const currentStatusMeta = STATUS_OPTIONS.find((s) => s.id === currentStatus) ?? STATUS_OPTIONS[0];

  return (
    <section className="page-view draft-view" aria-labelledby="draft-heading">
      <header className="page-header">
        <div>
          <div className="inline">
            <h1 id="draft-heading">草稿台</h1>
            <span className={currentStatusMeta.cls}>{currentStatusMeta.label}</span>
          </div>
          <p>从热榜选题或你的个人观点出发，收集多源证据、分节起草、人机共编到纯净成稿分发。</p>
        </div>
        <div className="inline">
          {draft && (
            <select
              className="select draft-status-select"
              aria-label="草稿状态"
              value={currentStatus}
              disabled={Boolean(pending)}
              onChange={(event) => changeDraftStatus(event.target.value as DraftStatus)}
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>
          )}
          <button type="button" className="button ghost" disabled={Boolean(pending)} onClick={() => resetWorkspace()}>
            <FilePlus2 size={15} />新建空白
          </button>
          <button ref={savedButton} className="button ghost" disabled={Boolean(pending)} onClick={showSaved}>
            <Archive size={15} />已存草稿
          </button>
        </div>
      </header>

      <nav className="draft-steps" aria-label="写作步骤">
        <a href="#draft-research">1. 选题 / 观点</a>
        <a href="#draft-materials">2. 证据与交锋</a>
        <a href="#draft-interview">3. 口述与大纲</a>
        <a href="#draft-preview">4. 起草与精修</a>
        <a href="#draft-publish">5. 成稿与分发</a>
      </nav>

      {pendingSeed && (
        <div className="card draft-seed-banner" role="region" aria-label="收到新传入的写作素材">
          <div className="stack" style={{ gap: 4 }}>
            <strong>收到来自上游的新选题/素材：{pendingSeed.title || pendingSeed.angle || pendingSeed.sourceNote || '未命名素材'}</strong>
            <span className="muted" style={{ fontSize: '0.8rem' }}>
              {pendingSeed.sourceNote ? `${pendingSeed.sourceNote} · ` : ''}
              含 {pendingSeed.comments?.length ?? 0} 条参考素材。可追加进当前草稿而不丢失已有进度。
            </span>
          </div>
          <div className="inline">
            <button type="button" className="button primary sm" disabled={Boolean(pending)} onClick={() => appendSeedToCurrent(pendingSeed)}>
              <Plus size={13} />追加到当前素材池
            </button>
            <button type="button" className="button ghost sm" disabled={Boolean(pending)} onClick={() => applySeedAsNew(pendingSeed)}>
              开一篇新草稿
            </button>
            <button type="button" className="icon-button" aria-label="忽略新素材" onClick={() => setPendingSeed(null)}>
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {(pending || feedback || error) && (
        <div className="draft-feedback">
          {pending && <p className="feedback" role="status">{pending}</p>}
          {error && <p className="feedback error" role="alert">{error}</p>}
          {!pending && !error && feedback && <p className="feedback" role="status">{feedback}</p>}
        </div>
      )}

      <div className="draft-layout">
        <div className="stack">
          {/* Step 1: 选题 / 观点起手 + 多源资料收集 */}
          <section className="card stack" id="draft-research">
            <div className="section-header">
              <h2>1. 选题、观点与多源搜料</h2>
              <button type="button" className="button ghost sm" disabled={Boolean(pending)} onClick={loadHotCandidates}>
                <Flame size={13} />从今日热榜挑题
              </button>
            </div>

            {hotOpen && (
              <div className="inset-card stack draft-hot-picker">
                <div className="section-header">
                  <strong>今日热榜候选（点任一条自动立题并搜料）</strong>
                  <button type="button" className="icon-button" aria-label="关闭热榜候选" onClick={() => setHotOpen(false)}>
                    <X size={14} />
                  </button>
                </div>
                {!hotList ? (
                  <p className="muted">正在拉取热榜…</p>
                ) : !hotList.length ? (
                  <p className="muted">暂未获取到热榜候选。</p>
                ) : (
                  <div className="draft-hot-list">
                    {hotList.map((item, idx) => (
                      <button
                        type="button"
                        key={`${item.title}-${idx}`}
                        className="draft-hot-item"
                        disabled={Boolean(pending)}
                        onClick={() => pickHotTopic(item)}
                      >
                        <strong>{item.title}</strong>
                        {item.summary && <small className="muted">{item.summary.slice(0, 72)}</small>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <label className="field">
              选题 / 草稿标题
              <input
                value={title}
                placeholder="例如：远程办公到底值不值得推，或直接写你想讨论的问题…"
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>

            <label className="field">
              你的核心观点 / 立场（可直接输入观点起手，无需先有评论）
              <textarea
                rows={2}
                value={thesis}
                placeholder="例如：远程办公不是效率工具，前提是团队先建好异步文档和新人答疑机制。"
                onChange={(event) => setThesis(event.target.value)}
              />
            </label>

            <div className="draft-source-checks" role="group" aria-label="资料收集来源">
              {RESEARCH_SOURCES.map((src) => {
                const active = selectedSources.includes(src.id);
                return (
                  <button
                    key={src.id}
                    type="button"
                    className={`qs-chip${active ? ' active' : ''}`}
                    aria-pressed={active}
                    onClick={() => toggleResearchSource(src.id)}
                  >
                    {src.label}
                  </button>
                );
              })}
            </div>

            <div className="inline">
              <button
                type="button"
                className="button primary"
                disabled={Boolean(pending) || (!title.trim() && !thesis.trim())}
                onClick={() => runResearch(false)}
              >
                <Search size={14} />一键收集资料
              </button>
              {activeMaterials.length > 0 && (
                <button
                  type="button"
                  className="button ghost"
                  disabled={Boolean(pending) || (!title.trim() && !thesis.trim())}
                  onClick={() => runResearch(true)}
                >
                  <Plus size={14} />追加调研素材
                </button>
              )}
              <button type="button" className="button ghost" disabled={Boolean(pending)} onClick={() => analyzeFromSource('account')}>
                <ScanText size={14} />拉取账号评论
              </button>
            </div>

            <details className="disclosures">
              <summary>手动粘贴素材 / 评论原文</summary>
              <form className="stack" style={{ marginTop: 8 }} onSubmit={(event) => { event.preventDefault(); analyzeFromSource('paste'); }}>
                <textarea
                  rows={3}
                  value={raw}
                  placeholder="粘贴评论、访谈记录、数据摘录或你的零散想法（不再误杀 15 字以下短观点）。"
                  onChange={(event) => setRaw(event.target.value)}
                />
                <div className="section-header">
                  <label className="inline" style={{ fontSize: '0.8rem' }}>
                    <input type="checkbox" checked={appendPaste} onChange={(event) => setAppendPaste(event.target.checked)} />
                    <span>追加到当前证据池</span>
                  </label>
                  <button className="button ghost" disabled={Boolean(pending) || !raw.trim()}>分析粘贴素材</button>
                </div>
              </form>
            </details>
          </section>

          {/* Step 2: 证据池、共识缺口卡、观点卡、交锋配对 */}
          <section className="card stack" id="draft-materials">
            <div className="section-header">
              <h2>2. 证据池与调研缺口</h2>
              <span className="tag tnum">{activeMaterials.length} 条可用出处</span>
            </div>

            {researchDigest && (
              <div className="inset-card stack draft-digest-box">
                <div className="section-header">
                  <strong><Sparkles size={13} /> 3 秒共识 vs 缺口卡</strong>
                  <span className="tag">{researchDigest.sourceCount} 条来源</span>
                </div>
                <p style={{ margin: 0, fontWeight: 560 }}>{researchDigest.oneLineVerdict}</p>
                <div className="pair-grid">
                  <div>
                    <small className="muted">高赞共识</small>
                    <ul className="bullet-list">{researchDigest.consensus.map((c, idx) => <li key={idx}>{c}</li>)}</ul>
                  </div>
                  <div>
                    <small className="muted">讨论盲区 / 可切入缺口</small>
                    <ul className="bullet-list">{researchDigest.gaps.map((g, idx) => <li key={idx}>{g}</li>)}</ul>
                  </div>
                </div>
              </div>
            )}

            {!activeMaterials.length ? (
              <p className="muted">
                点上方「一键收集资料」拉取知乎高赞、直答、本地笔记与囤料篮证据；也可以不拉外部素材，直接凭你的观点和五问口述起草。
              </p>
            ) : (
              <div className="draft-material-list">
                {activeMaterials.map((mat) => (
                  <article className="inset-card stack draft-material-item" key={mat.cid}>
                    <div className="section-header">
                      <div className="inline">
                        <Citation id={mat.cid} />
                        <strong>{mat.author}</strong>
                        <span className="tag">{SOURCE_KIND_LABELS[mat.sourceKind ?? 'comment'] ?? '素材'}</span>
                      </div>
                      <div className="inline">
                        {mat.url && (
                          <button
                            type="button"
                            className="icon-button"
                            title="打开来源原文"
                            aria-label="打开来源原文"
                            onClick={() => void api.openExternalUrl(mat.url!)}
                          >
                            <ExternalLink size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-button"
                          title={`移出 ${mat.cid}`}
                          aria-label={`移出 ${mat.cid}`}
                          onClick={() => removeMaterial(mat.cid)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                    {mat.title && <small className="muted">{mat.title}</small>}
                    <p className="draft-material-text">{mat.text.slice(0, 180)}{mat.text.length > 180 ? '…' : ''}</p>
                  </article>
                ))}
              </div>
            )}

            <details className="disclosures" open={Boolean(analysis?.conflicts.length)}>
              <summary>
                观点卡（{analysis?.viewpointCards.length ?? 0}）与交锋配对（{analysis?.conflicts.length ?? 0}）
              </summary>
              <div className="stack" style={{ marginTop: 8 }}>
                {analysis?.conflicts.map(({ topic, sideA, sideB, tension }, index) => (
                  <article className="inset-card stack" key={`conflict-${index}`}>
                    <h3>交锋 · {topic}</h3>
                    <div className="pair-grid">
                      {[sideA, sideB].map((side) => (
                        <p key={side.cid}><Citation id={side.cid} /> {side.view}</p>
                      ))}
                    </div>
                    <p className="muted">{tension}</p>
                  </article>
                ))}
                {analysis?.viewpointCards.map((card) => (
                  <article className="inset-card stack" key={card.cid}>
                    <div className="inline"><Citation id={card.cid} /><strong>{card.author}</strong></div>
                    <h3>{card.stance}</h3>
                    <p>{card.coreArgument}</p>
                    <blockquote>{card.quote}</blockquote>
                  </article>
                ))}
              </div>
            </details>
          </section>

          {/* Step 3: 动态五问口述与大纲 */}
          <form className="card stack" id="draft-interview" onSubmit={(event) => { event.preventDefault(); generate(); }}>
            <div className="section-header">
              <h2>3. 口述与大纲</h2>
              {dynamicQuestions && <span className="tag accent">已按当前观点/缺口定制追问</span>}
            </div>
            {activeQuestions.map((question, idx) => (
              <label className="field" key={`q-${idx}`}>
                <span>Q{idx + 1}. {question}</span>
                <textarea
                  rows={2}
                  value={answers[question] ?? answers[DEFAULT_QUESTIONS[idx]] ?? ''}
                  placeholder={idx === 0 && thesis.trim() ? `已默认承接核心观点：${thesis.trim().slice(0, 32)}…` : undefined}
                  onChange={(event) => setAnswers({ ...answers, [question]: event.target.value })}
                />
              </label>
            ))}

            <label className="field">
              写作框架
              <select className="select" value={framework} onChange={(event) => setFramework(event.target.value as DraftFramework | '')}>
                <option value="">
                  自动匹配（{analysis?.recommendedFramework
                    ? `推荐：${FRAMEWORK_OPTIONS.find((item) => item.id === analysis.recommendedFramework)?.label ?? '观点交锋'}`
                    : '按交锋与经历判断'}）
                </option>
                {FRAMEWORK_OPTIONS.map((item) => (
                  <option key={item.id} value={item.id}>{item.label} · {item.hint}</option>
                ))}
              </select>
            </label>

            <div className="section-header">
              <h3>大纲</h3>
              <button type="button" className="button ghost" onClick={() => setOutline([...outline, ''])}>
                <Plus size={14} />添加一节
              </button>
            </div>
            {!outline.length && <p className="muted">留空时，刘看山会根据观点、证据池和口述自动拟定大纲。</p>}
            <ol className="outline-list">
              {outline.map((heading, index) => (
                <li className="field-row" key={index}>
                  <input
                    aria-label={'第 ' + (index + 1) + ' 节标题'}
                    value={heading}
                    onChange={(event) => setOutline(outline.map((item, position) => (position === index ? event.target.value : item)))}
                  />
                  <button
                    className="icon-button"
                    type="button"
                    disabled={index === 0}
                    aria-label={'上移第 ' + (index + 1) + ' 节'}
                    onClick={() => moveOutline(index, -1)}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    className="icon-button"
                    type="button"
                    disabled={index === outline.length - 1}
                    aria-label={'下移第 ' + (index + 1) + ' 节'}
                    onClick={() => moveOutline(index, 1)}
                  >
                    <ArrowDown size={13} />
                  </button>
                  <button
                    className="icon-button"
                    type="button"
                    aria-label={'移除第 ' + (index + 1) + ' 节'}
                    onClick={() => setOutline(outline.filter((_, position) => position !== index))}
                  >
                    <Trash2 size={13} />
                  </button>
                </li>
              ))}
            </ol>

            <button className="button primary align-start" disabled={Boolean(pending) || (!title.trim() && !thesis.trim())}>
              <PenLine size={15} />分节起草（带上下文衔接与五维自检）
            </button>
          </form>

          {/* 风格卡与改稿记忆飞轮 */}
          <details className="card disclosures">
            <summary>
              风格卡与改稿记忆
              {styleCard && <span className="tag success">风格已存</span>}
              {Boolean(profile?.rules.length) && <span className="tag accent">{profile?.rules.length} 条偏好</span>}
            </summary>
            <form className="stack" style={{ marginTop: 8 }} onSubmit={(event) => { event.preventDefault(); extractStyle(); }}>
              {samples.map((sample, index) => (
                <label className="field" key={index}>
                  旧文 {index + 1}
                  <textarea
                    rows={3}
                    value={sample}
                    placeholder="可粘贴文章或代表性段落（只学节奏，不复用旧经历）"
                    onChange={(event) => setSamples(samples.map((item, position) => (position === index ? event.target.value : item)))}
                  />
                </label>
              ))}
              <button className="button ghost align-start" disabled={Boolean(pending) || !samples.some((sample) => sample.trim())}>
                提取并保存风格卡
              </button>
            </form>
            {styleCard && (
              <div className="inset-card stack" style={{ marginTop: 8 }}>
                <p>{styleCard.rawSummary}</p>
                <dl className="detail-list">
                  <dt>人称</dt><dd>{styleCard.pov}</dd>
                  <dt>句式</dt><dd>{styleCard.sentenceStyle}</dd>
                  <dt>开头</dt><dd>{styleCard.opener}</dd>
                  <dt>语气</dt><dd>{styleCard.toneNote}</dd>
                  {Boolean(styleCard.signatureWords.length) && (
                    <>
                      <dt>常用词</dt><dd>{styleCard.signatureWords.join('、')}</dd>
                    </>
                  )}
                </dl>
                <button type="button" className="button ghost align-start" disabled={Boolean(pending)} onClick={removeSavedStyle}>
                  清除默认风格卡
                </button>
              </div>
            )}
            <div className="inset-card stack" style={{ marginTop: 8 }}>
              <strong>改稿偏好飞轮（AI 指令 + 手工改稿 Diff 双通道自学习）</strong>
              {!profile?.rules.length ? (
                <p className="muted">
                  每次在右侧直接手动改稿或提 AI 改写指令，都会自动沉淀表达习惯；重复 ≥ 2 次或手动固定即成长期规则。
                </p>
              ) : (
                <ul className="draft-rule-list">
                  {profile.rules.map((item) => (
                    <li className="draft-rule-item" key={item.id}>
                      <div className="stack">
                        <div className="inline">
                          <span className={item.hard ? 'tag success' : 'tag'}>
                            {item.hard ? '长期规则' : `软参考 · ${item.count}次`}
                          </span>
                          <span className="tag">{SCOPE_LABELS[item.scope] ?? item.scope}</span>
                          <span className="muted">置信 {item.confidence}</span>
                        </div>
                        <p>{item.rule}</p>
                      </div>
                      <div className="inline">
                        <button
                          type="button"
                          className="button ghost"
                          disabled={Boolean(pending)}
                          onClick={() => toggleRuleConfirm(item.id, !item.confirmed)}
                        >
                          <Pin size={13} />{item.confirmed ? '降回软参考' : '设为长期'}
                        </button>
                        <button
                          type="button"
                          className="button ghost"
                          disabled={Boolean(pending)}
                          onClick={() => muteRule(item.id)}
                        >
                          <Ban size={13} />以后别这样
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </details>
        </div>

        {/* 右侧：Step 4 起草精修、版本历史 & Step 5 成稿交付分发 */}
        <section ref={previewRef} className="card stack draft-preview" id="draft-preview" aria-labelledby="draft-preview-heading">
          <div className="section-header">
            <h2 id="draft-preview-heading">4. 草稿精修与成稿</h2>
            {draft && (
              <div className="inline">
                <button
                  type="button"
                  className="button primary sm"
                  disabled={Boolean(pending)}
                  onClick={() => copyFormattedDraft('clean')}
                >
                  <Copy size={13} />复制纯净知乎版
                </button>
                <button
                  type="button"
                  className="button ghost sm"
                  disabled={Boolean(pending)}
                  onClick={() => downloadDraftMarkdown('clean')}
                >
                  <Download size={13} />下载 .md
                </button>
              </div>
            )}
          </div>

          {!draft ? (
            <div className="empty-state">
              <img className="draft-empty-art" src={assetUrl('anime/writing.png')} alt="" />
              <p>从左侧选热榜或写下观点 → 一键搜料 → 分节起草，正文、五维体检与版本历史都会落在这里。</p>
            </div>
          ) : (
            <>
              <div className="section-header">
                <div className="segmented" aria-label="切换草稿预览模式">
                  <button aria-pressed={preview === 'sections'} onClick={() => setPreview('sections')}>分节共编</button>
                  <button aria-pressed={preview === 'markdown'} onClick={() => setPreview('markdown')}>含出处全文</button>
                  <button aria-pressed={preview === 'clean'} onClick={() => setPreview('clean')}>纯净发布态</button>
                </div>
                <span className="muted tnum" style={{ fontSize: '0.76rem' }}>
                  约 {cleanPreviewMarkdown.replace(/\s+/g, '').length} 字
                  {draft.revisions?.length ? ` · ${draft.revisions.length} 个历史版本` : ''}
                </span>
              </div>

              {draft.review && (
                <ReviewSummaryCard
                  review={draft.review}
                  framework={draft.brief?.framework}
                  pending={Boolean(pending)}
                  onReview={runReview}
                />
              )}

              {Boolean(draft.violations.length) && (
                <p className="feedback error" role="alert">发现禁用词 · {draft.violations.join('、')}</p>
              )}
              {Boolean(draft.uncitedSentences.length) && (
                <details className="feedback warning">
                  <summary>未获引用支持而被拦截的事实断言（{draft.uncitedSentences.length}）</summary>
                  <ul>{draft.uncitedSentences.map((sentence, index) => <li key={index}>{sentence}</li>)}</ul>
                </details>
              )}

              {/* 整篇级 AI 修订条 */}
              <form
                className="field-row draft-global-revise"
                onSubmit={(event) => {
                  event.preventDefault();
                  runGlobalRevise();
                }}
              >
                <input
                  aria-label="整篇修订指令"
                  placeholder="整篇级修订：例如「全文压短 30%」「换一个更有张力的知乎标题」「合并第 2 和第 3 节」"
                  value={globalInstruction}
                  onChange={(event) => setGlobalInstruction(event.target.value)}
                />
                <button className="button ghost" disabled={Boolean(pending) || !globalInstruction.trim()}>
                  <Wand2 size={14} />整篇修订
                </button>
              </form>

              {preview === 'markdown' ? (
                <MarkdownPreview markdown={draft.markdown} />
              ) : preview === 'clean' ? (
                <div className="inset-card stack">
                  <div className="section-header">
                    <span className="tag success">纯净发布预览（已剥离 [cXX]/[uXX]）</span>
                    <button type="button" className="button ghost sm" disabled={Boolean(pending)} onClick={() => copyFormattedDraft('footnotes')}>
                      <Copy size={13} />复制带尾注版
                    </button>
                  </div>
                  <MarkdownPreview markdown={cleanPreviewMarkdown} />
                </div>
              ) : (
                <>
                  <p className="muted">
                    出处图例：<span className="citation">[c01]</span> 调研/评论素材 ·{' '}
                    <span className="citation user-citation">[u01]</span> 你的观点与口述
                  </p>

                  {editingTitle ? (
                    <form
                      className="field-row"
                      onSubmit={(event) => {
                        event.preventDefault();
                        saveTitleEdit();
                      }}
                    >
                      <input
                        aria-label="编辑文章标题"
                        value={titleDraft}
                        autoFocus
                        onChange={(event) => setTitleDraft(event.target.value)}
                      />
                      <button type="submit" className="button primary sm" disabled={Boolean(pending) || !titleDraft.trim()}>
                        <Save size={13} />保存标题
                      </button>
                      <button type="button" className="button ghost sm" onClick={() => setEditingTitle(false)}>取消</button>
                    </form>
                  ) : (
                    <div className="section-header">
                      <h3 className="draft-title">{draft.title}</h3>
                      <button
                        type="button"
                        className="button ghost sm"
                        disabled={Boolean(pending)}
                        onClick={() => {
                          setTitleDraft(draft.title);
                          setEditingTitle(true);
                        }}
                      >
                        <Edit3 size={13} />改标题
                      </button>
                    </div>
                  )}

                  {draft.sections.map((section) => {
                    const isEditing = editingSection?.index === section.index;
                    return (
                      <article
                        className={`inset-card stack${liveSectionIndex === section.index ? ' draft-section-live' : ''}`}
                        key={section.index}
                      >
                        <div className="section-header">
                          <div className="inline">
                            <h3>{section.heading}</h3>
                            {liveSectionIndex === section.index && (
                              <span className="draft-live-pill">实时同步写入 · 已附出处</span>
                            )}
                          </div>
                          {!isEditing && (
                            <div className="inline">
                              <button
                                type="button"
                                className="button ghost sm"
                                disabled={Boolean(pending)}
                                onClick={() =>
                                  setEditingSection({
                                    index: section.index,
                                    heading: section.heading,
                                    content: section.content,
                                  })
                                }
                              >
                                <Edit3 size={12} />直接编辑
                              </button>
                              <button
                                type="button"
                                className="icon-button"
                                disabled={Boolean(pending) || section.index === 0}
                                title="上移本节"
                                aria-label="上移本节"
                                onClick={() => moveDraftSection(section.index, -1)}
                              >
                                <ArrowUp size={13} />
                              </button>
                              <button
                                type="button"
                                className="icon-button"
                                disabled={Boolean(pending) || section.index === draft.sections.length - 1}
                                title="下移本节"
                                aria-label="下移本节"
                                onClick={() => moveDraftSection(section.index, 1)}
                              >
                                <ArrowDown size={13} />
                              </button>
                              <button
                                type="button"
                                className="icon-button"
                                disabled={Boolean(pending) || draft.sections.length <= 1}
                                title="删除本节"
                                aria-label="删除本节"
                                onClick={() => deleteDraftSection(section.index)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          )}
                        </div>

                        {isEditing ? (
                          <form
                            className="stack draft-inline-editor"
                            onSubmit={(event) => {
                              event.preventDefault();
                              saveSectionEdit();
                            }}
                          >
                            <label className="field">
                              小标题
                              <input
                                value={editingSection.heading}
                                onChange={(event) => setEditingSection({ ...editingSection, heading: event.target.value })}
                              />
                            </label>
                            <label className="field">
                              正文（直接微调字句，保存时自动学习你的改稿习惯并留版本快照）
                              <textarea
                                rows={7}
                                value={editingSection.content}
                                onChange={(event) => setEditingSection({ ...editingSection, content: event.target.value })}
                              />
                            </label>
                            <div className="inline">
                              <button type="submit" className="button primary sm" disabled={Boolean(pending)}>
                                <Save size={13} />保存并学习偏好
                              </button>
                              <button type="button" className="button ghost sm" onClick={() => setEditingSection(null)}>
                                取消
                              </button>
                            </div>
                          </form>
                        ) : (
                          <>
                            <MarkdownPreview markdown={section.content} />
                            <form
                              className="field-row rewrite-form"
                              onSubmit={(event) => {
                                event.preventDefault();
                                rewrite(section.index);
                              }}
                            >
                              <input
                                aria-label={'改写「' + section.heading + '」的要求'}
                                placeholder="AI 局部改写：例如「语气再直接一点」「拆成更短的句子」"
                                value={instructions[section.index] ?? ''}
                                onChange={(event) => setInstructions({ ...instructions, [section.index]: event.target.value })}
                              />
                              <button className="button ghost" disabled={Boolean(pending) || !instructions[section.index]?.trim()}>
                                改写本节
                              </button>
                            </form>
                          </>
                        )}
                      </article>
                    );
                  })}

                  <button
                    type="button"
                    className="button ghost align-start"
                    disabled={Boolean(pending)}
                    onClick={addDraftSection}
                  >
                    <Plus size={14} />手动新增一节
                  </button>
                </>
              )}

              {/* 版本历史与行级 Diff */}
              <details className="inset-card disclosures draft-revisions">
                <summary>
                  <History size={14} />版本历史与差异回退（{draft.revisions?.length ?? 0}）
                </summary>
                {!draft.revisions?.length ? (
                  <p className="muted" style={{ marginTop: 8 }}>
                    每次手工编辑、AI 局部改写、整篇修订或自动修补前都会自动留存快照，改崩可一键回退。
                  </p>
                ) : (
                  <div className="stack" style={{ marginTop: 8 }}>
                    {[...draft.revisions].reverse().map((rev) => {
                      const activeDiff = compareRevisionId === rev.id;
                      return (
                        <div className="draft-revision-row" key={rev.id}>
                          <div className="stack" style={{ gap: 2 }}>
                            <strong>{rev.label}</strong>
                            <small className="muted tnum">
                              {timeFmt.format(rev.createdAt)} · 《{rev.title.slice(0, 22)}》
                            </small>
                          </div>
                          <div className="inline">
                            <button
                              type="button"
                              className={activeDiff ? 'button primary sm' : 'button ghost sm'}
                              onClick={() => setCompareRevisionId(activeDiff ? null : rev.id)}
                            >
                              {activeDiff ? '收起差异' : '对比差异'}
                            </button>
                            <button
                              type="button"
                              className="button ghost sm"
                              disabled={Boolean(pending)}
                              onClick={() => restoreRevision(rev.id)}
                            >
                              <RotateCcw size={12} />回退此版
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    {comparedRevision && (
                      <div className="draft-diff-box" aria-label="版本逐行差异对比">
                        <div className="section-header" style={{ marginBottom: 6 }}>
                          <small className="muted">对比：「{comparedRevision.label}」 → 当前版本</small>
                          <button type="button" className="icon-button" onClick={() => setCompareRevisionId(null)}>
                            <X size={13} />
                          </button>
                        </div>
                        <pre className="draft-diff-pre">
                          {diffLines.map((line, idx) => (
                            <span key={idx} className={`diff-line diff-${line.type}`}>
                              {line.type === 'add' ? '+ ' : line.type === 'remove' ? '- ' : '  '}
                              {line.text}
                            </span>
                          ))}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </details>

              {/* Step 5: 成稿交付、配图封面与多平台真改写 */}
              <section className="inset-card stack draft-publish-box" id="draft-publish">
                <div className="section-header">
                  <h3>5. 成稿交付与定稿出口</h3>
                  {currentStatus !== 'finalized' ? (
                    <button
                      type="button"
                      className="button primary sm"
                      disabled={Boolean(pending)}
                      onClick={() => changeDraftStatus('finalized')}
                    >
                      <CheckCircle2 size={13} />标为已定稿
                    </button>
                  ) : (
                    <span className="tag success"><CheckCircle2 size={13} />已定稿 · 发布权 100% 在你</span>
                  )}
                </div>

                <div className="inline">
                  <button type="button" className="button primary sm" disabled={Boolean(pending)} onClick={() => copyFormattedDraft('clean')}>
                    <Copy size={13} />复制纯净知乎版
                  </button>
                  <button type="button" className="button ghost sm" disabled={Boolean(pending)} onClick={() => copyFormattedDraft('footnotes')}>
                    <Copy size={13} />复制带参考尾注版
                  </button>
                  <button type="button" className="button ghost sm" disabled={Boolean(pending)} onClick={() => copyFormattedDraft('raw')}>
                    <Copy size={13} />复制含锚点原稿
                  </button>
                  <button type="button" className="button ghost sm" disabled={Boolean(pending)} onClick={() => downloadDraftMarkdown('footnotes')}>
                    <Download size={13} />导出带尾注 .md
                  </button>
                </div>

                {/* 可选文章封面图生成 */}
                <details className="disclosures" open={Boolean(draft.cover)}>
                  <summary><ImageIcon size={14} />文章封面 / 配图（Seedream + 编辑风 SVG 兜底）</summary>
                  <div className="stack" style={{ marginTop: 8 }}>
                    <div className="inline">
                      <div className="segmented" role="group" aria-label="封面比例">
                        <button type="button" aria-pressed={coverRatio === '16:9'} onClick={() => setCoverRatio('16:9')}>
                          16:9 知乎/公众号
                        </button>
                        <button type="button" aria-pressed={coverRatio === '3:4'} onClick={() => setCoverRatio('3:4')}>
                          3:4 小红书竖图
                        </button>
                      </div>
                      <button type="button" className="button ghost sm" disabled={Boolean(pending)} onClick={generateCover}>
                        <Sparkles size={13} />{draft.cover ? '重新生成封面' : '生成封面图'}
                      </button>
                      {draft.cover && (
                        <button
                          type="button"
                          className="button ghost sm"
                          onClick={() => void downloadImageUrl(draft.cover!.imageUrl, `${draft.title.slice(0, 20)}-cover.png`)}
                        >
                          <Download size={13} />下载封面
                        </button>
                      )}
                    </div>
                    {draft.cover && (
                      <div className="draft-cover-preview">
                        <img src={draft.cover.imageUrl} alt={`${draft.title} 封面`} />
                        <small className="muted">
                          {draft.cover.ratio} · {draft.cover.source === 'seedream' ? 'Seedream' : '编辑风矢量封面'}
                        </small>
                      </div>
                    )}
                  </div>
                </details>

                {/* 多平台真改写（自动持久化回显） */}
                <details className="disclosures draft-crosspost" open={Object.keys(crossPosts).length > 0}>
                  <summary>
                    <Share2 size={14} />多平台真改写（公众号 / 小红书 / 即刻 · 自动落库）
                  </summary>
                  <div className="inline" style={{ marginTop: 8 }}>
                    {CROSS_POST_PLATFORMS.map((item) => (
                      <button
                        type="button"
                        key={item.id}
                        className={activePlatform === item.id && crossPosts[item.id] ? 'button primary sm' : 'button ghost sm'}
                        disabled={Boolean(pending)}
                        onClick={() => {
                          if (crossPosts[item.id] && activePlatform !== item.id) {
                            setActivePlatform(item.id);
                          } else {
                            runCrossPost(item.id);
                          }
                        }}
                      >
                        {item.label}{crossPosts[item.id] ? ' ✓' : ''}
                      </button>
                    ))}
                    {crossPosts[activePlatform] && (
                      <button
                        type="button"
                        className="button text-button"
                        disabled={Boolean(pending)}
                        onClick={() => runCrossPost(activePlatform)}
                      >
                        重新改写
                      </button>
                    )}
                  </div>
                  {crossPosts[activePlatform] && (() => {
                    const cp = crossPosts[activePlatform]!;
                    return (
                      <div className="stack draft-crosspost-result">
                        <div className="section-header">
                          <div className="inline">
                            <span className={cp.passedGate ? 'tag success' : 'tag warning'}>
                              {cp.passedGate ? '双质量门通过' : '建议微调'}
                            </span>
                            <span className="tag">{cp.wordCount} 字</span>
                            <span className="tag">相似度 {Math.round(cp.similarity * 100)}%</span>
                          </div>
                          <button
                            type="button"
                            className="button ghost sm"
                            disabled={Boolean(pending)}
                            onClick={() => void run('正在复制改写稿…', async (isCurrent) => {
                              const text = `${cp.title}\n\n${cp.content}${cp.tags.length ? '\n\n' + cp.tags.map((t) => `#${t}`).join(' ') : ''}`;
                              await copyText(text);
                              if (isCurrent()) setFeedback(`${cp.platformLabel}改写稿已复制（发布权由你手动决定）。`);
                            })}
                          >
                            <Copy size={13} />复制{cp.platformLabel}版
                          </button>
                        </div>
                        <h4>{cp.title}</h4>
                        <MarkdownPreview markdown={cp.content} />
                        {Boolean(cp.tags.length) && (
                          <div className="inline">
                            {cp.tags.map((tag) => <span className="tag accent" key={tag}>#{tag}</span>)}
                          </div>
                        )}
                        {Boolean(cp.gateNotes.length) && (
                          <div className="feedback warning">
                            <ul>{cp.gateNotes.map((note, idx) => <li key={idx}>{note}</li>)}</ul>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </details>
              </section>
            </>
          )}
        </section>
      </div>

      {/* 已存草稿管理抽屉（带状态标、时间、删除） */}
      <dialog ref={drawer} className="saved-drawer" aria-labelledby="saved-drafts-heading" onClose={() => savedButton.current?.focus()}>
        <div className="stack">
          <div className="section-header">
            <h2 id="saved-drafts-heading">已存草稿</h2>
            <form method="dialog"><button className="button ghost" autoFocus>关闭</button></form>
          </div>
          {!saved ? (
            <p className="muted" role="status">正在读取草稿…</p>
          ) : !saved.length ? (
            <p className="muted">还没有保存的草稿。</p>
          ) : (
            <div className="stack">
              {saved.map((item) => {
                const st = STATUS_OPTIONS.find((s) => s.id === (item.status ?? 'drafting')) ?? STATUS_OPTIONS[1];
                return (
                  <div className="draft-saved-row" key={item.id}>
                    <button className="button ghost saved-item" onClick={() => openSaved(item)}>
                      <FileText size={14} />
                      <span className="draft-saved-title">{item.title}</span>
                      <span className={st.cls}>{st.label}</span>
                      {item.updatedAt && <small className="muted tnum">{timeFmt.format(item.updatedAt)}</small>}
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      title="删除草稿"
                      aria-label={`删除草稿 ${item.title}`}
                      disabled={Boolean(pending)}
                      onClick={() => removeSavedDraft(item.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </dialog>
    </section>
  );
}
