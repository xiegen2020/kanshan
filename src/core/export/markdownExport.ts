import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { DraftRecord } from '../memory/sqliteStore.js';
import type {
  BasketItemDTO, DiaryDTO, MarkdownExportResultDTO, MemoryDTO, SelectionRecordDTO, TradeReviewDTO, ZhihuQuickHitDTO,
} from '../../shared/apiTypes.js';

interface MarkdownExportInput {
  outputDir: string;
  memories: MemoryDTO[];
  drafts: DraftRecord[];
  clips: SelectionRecordDTO[];
  basket: BasketItemDTO[];
  reviews: TradeReviewDTO[];
  diary: DiaryDTO[];
  nowMs?: number;
}

const MEMORY_KINDS: MemoryDTO['kind'][] = ['fact', 'event', 'promise', 'preference', 'boundary'];

function isoDate(ms: number): string {
  return new Date(ms).toISOString();
}

function yamlString(value: string): string {
  // YAML double-quoted scalars accept JSON escapes. Escape YAML line breaks and restricted controls too.
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029]/g, (char) => (
    `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  ));
}

function document(fields: Record<string, string | number>, body: string): string {
  const frontmatter = Object.entries(fields).map(([key, value]) => (
    `${key}: ${typeof value === 'string' ? yamlString(value) : value}`
  ));
  return ['---', ...frontmatter, '---', '', body].join('\n').replace(/\n*$/, '\n');
}

function inline(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]<>#|]/g, '\\$&');
}

function zhihuReferences(items: ZhihuQuickHitDTO[], includeExcerpt = false): string[] {
  return items.map((item) => {
    const title = inline(item.title);
    const url = URL.canParse(item.url) ? new URL(item.url) : null;
    const link = url && (url.protocol === 'https:' || url.protocol === 'http:')
      ? `[${title}](<${url.href}>)`
      : title;
    const excerpt = includeExcerpt && item.excerpt ? `：${inline(item.excerpt)}` : '';
    return `- ${link}（${item.votes} 赞）${excerpt}`;
  });
}

function draftBasename(title: string): string {
  const cleaned = title.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-').trim();
  let base = '';
  let bytes = 0;
  for (const char of cleaned) {
    bytes += Buffer.byteLength(char);
    if (bytes > 220) break;
    base += char;
  }
  base = base.replace(/^\.+|[. ]+$/g, '') || '未命名草稿';
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i.test(base)) return `_${base}`;
  return base;
}

function relativeLink(title: string, path: string): string {
  const href = path.split('/').map((segment) => encodeURIComponent(segment).replace(/[()]/g, (char) => (
    char === '(' ? '%28' : '%29'
  ))).join('/');
  return `[${inline(title)}](${href})`;
}

export function exportWorkspaceToMarkdown(input: MarkdownExportInput): MarkdownExportResultDTO {
  const { memories, drafts, clips, basket, reviews, diary } = input;
  const exportDir = resolve(input.outputDir);
  const exportedAt = isoDate(input.nowMs ?? Date.now());
  const counts = {
    memories: memories.length, drafts: drafts.length, clips: clips.length,
    basket: basket.length, reviews: reviews.length, diary: diary.length,
  };
  const files: string[] = [];

  function write(path: string, markdown: string, flag: 'w' | 'wx' = 'w'): void {
    const destination = join(exportDir, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, markdown, { encoding: 'utf8', flag });
    files.push(path);
  }

  function writeSection(path: string, title: string, count: number, sections: string[]): void {
    const body = [`# ${title}`, ...sections].join('\n\n');
    write(path, document({ title, exportedAt, count }, body));
  }

  const draftsDir = join(exportDir, 'drafts');
  mkdirSync(draftsDir, { recursive: true });
  const occupied = new Set(readdirSync(draftsDir).map((name) => name.normalize('NFC').toLowerCase()));
  const draftLinks = drafts.map((draft) => {
    const title = draft.title || '未命名草稿';
    const base = draftBasename(title);
    const markdown = document({ title, exportedAt, id: draft.id, updatedAt: isoDate(draft.updatedAt) }, draft.markdown);

    for (let number = 1; ; number++) {
      const filename = number === 1 ? `${base}.md` : `${base}-${number}.md`;
      const normalized = filename.toLowerCase();
      if (occupied.has(normalized)) continue;
      const path = `drafts/${filename}`;
      try {
        write(path, markdown, 'wx');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw error;
      }
      occupied.add(normalized);
      return `  - ${relativeLink(title, path)}`;
    }
  });

  writeSection('memories/memories.md', '共同记忆', counts.memories, MEMORY_KINDS.map((kind) => [
    `## ${kind}`,
    ...memories.filter((memory) => memory.kind === kind).map((memory) => [
      `### ${inline(memory.subject || `记忆 ${memory.id}`)}`,
      `- 重要度：${memory.importance}\n- 创建时间：${isoDate(memory.createdAt)}\n- 置顶：${memory.pinned ? '是' : '否'}`,
      ...(memory.dueAt === null ? [] : [`到期时间：${isoDate(memory.dueAt)}`]),
      memory.content,
    ].join('\n\n')),
  ].join('\n\n')));

  writeSection('clips/selection-trails.md', '划词足迹', counts.clips, [...clips]
    .sort((a, b) => b.createdAt - a.createdAt).map((clip) => [
      `## ${inline(clip.query)}`,
      `- 创建时间：${isoDate(clip.createdAt)}\n- 来源软件：${inline(clip.sourceApp)}\n- 动作：${clip.action}`,
      `收藏：${clip.pinned ? '是' : '否'}`,
      ...(clip.note ? [`备注：${clip.note}`] : []),
      ...(clip.zhihuSnapshot.length ? ['### 缓存的知乎高赞链接', zhihuReferences(clip.zhihuSnapshot).join('\n')] : []),
    ].join('\n\n')));

  writeSection('basket/material-basket.md', '草稿素材篮', counts.basket, basket.map((item) => [
    `## ${inline(item.query)}`,
    `- 创建时间：${isoDate(item.createdAt)}\n- 来源软件：${inline(item.sourceApp)}`,
    `标签：${item.tags.map(inline).join('、') || '无'}`,
    ...(item.note ? [`备注：${item.note}`] : []),
    ...(item.zhihuSnapshot.length ? ['### 知乎佐证', zhihuReferences(item.zhihuSnapshot, true).join('\n')] : []),
  ].join('\n\n')));

  writeSection('stock-reviews/reviews.md', '交易复盘手账', counts.reviews, [
    '> 本手账仅供个人记录与复盘，不构成投资建议。',
    ...[...reviews].sort((a, b) => b.day.localeCompare(a.day)).map((review) => [
      `## ${inline(review.day)}`,
      `- 心情：${inline(review.mood)}\n- 标签：${review.tags.map(inline).join('、') || '无'}\n- 标的：${review.symbols.map(inline).join('、') || '无'}`,
      '### 盘面', review.marketView,
      '### 操作', review.operations,
      '### 持仓', review.positions,
      '### 总结', review.summary,
    ].join('\n\n')),
  ]);

  writeSection('diary/kanshan-diary.md', '刘看山日记', counts.diary, [...diary]
    .sort((a, b) => b.date.localeCompare(a.date)).map((entry) => [
      `## ${inline(entry.date)}`,
      `心情：${inline(entry.mood)}`,
      entry.content,
      ...(entry.comic?.panels?.length
        ? [
          `### 漫画分镜（${entry.comic.style === 'single-panel' ? '单格漫画' : entry.comic.style === 'six-panel' ? '六格漫画 2×3' : entry.comic.style === 'eight-panel' ? '八格漫画 2×4' : entry.comic.style === 'multi-page' ? `连载长漫（${entry.comic.panels.length}格）` : '四格漫画 2×2'}）`,
          entry.comic.panels.map((p, idx) => `${idx + 1}. ${inline(p)}`).join('\n'),
        ]
        : []),
    ].join('\n\n')));

  write('README.md', document({ title: '刘看山工作区', exportedAt }, [
    '# 刘看山工作区', '', `导出时间：${exportedAt}`, '',
    `- [共同记忆](memories/memories.md)（${counts.memories} 条）`,
    `- [草稿](drafts/)（${counts.drafts} 篇）`, ...draftLinks,
    `- [划词足迹](clips/selection-trails.md)（${counts.clips} 条）`,
    `- [草稿素材篮](basket/material-basket.md)（${counts.basket} 条）`,
    `- [交易复盘手账](stock-reviews/reviews.md)（${counts.reviews} 篇）`,
    `- [刘看山日记](diary/kanshan-diary.md)（${counts.diary} 篇）`,
  ].join('\n')));

  return { ok: true, exportDir, fileCount: files.length, counts, files };
}
