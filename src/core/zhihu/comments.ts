import {
  MockCommentSource,
  readComments,
  scoreComment,
  shouldKeep,
  type BriefedComment,
  type RawComment,
} from '../tools/readComments.js';
import { createZhihuCli, type ZhihuCli } from './cli.js';
import { isDistressingExternalText } from '../safety/crisisGuard.js';
import { sanitizeZhihuText } from './textClean.js';

export type CommentSourceMode = 'cli' | 'paste' | 'demo';

type RankedComment = BriefedComment & { id: string; rawText: string; likes: number; score: number };

const NOISE_LINE = /^(?:(?:赞同|点赞)\s*[\d.,万wWkK]*|回复|展开(?:全部)?回复|收起回复|IP\s*(?:属地|归属地)\s*[:：]?.*|(?:发布于|编辑于|发表于)\s*.+|(?:今天|昨天|前天)(?:\s+\d{1,2}:\d{2})?|\d+\s*(?:分钟|小时|天|个月|年)前|(?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?)$/i;
const AUTHOR_PREFIX = /^([^：:\s，。！？!?、]{1,24}(?: [^：:\s，。！？!?、]{1,24})?)\s*[:：]\s*(.*)$/;
const PARAGRAPH_PREFIX = /^(?:因为|所以|但是|比如|例如|原因|问题|结论|补充|举个例子|总结|https?)$/i;

function readerName(number: number): string {
  let letters = '';
  for (let n = number; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + (n - 1) % 26) + letters;
  }
  return '读者' + letters;
}

export function parsePastedComments(rawText: string): RawComment[] {
  const comments: RawComment[] = [];
  let anonymous = 0;
  let author: string | undefined;
  let lines: string[] = [];

  function flush(): void {
    if (lines.length) {
      const cleaned = sanitizeZhihuText(lines.join('\n'));
      if (cleaned) {
        comments.push({
          id: 'paste-' + (comments.length + 1),
          author: author ?? readerName(++anonymous),
          text: cleaned,
          likes: 0,
          ts: 0,
        });
      }
    }
    author = undefined;
    lines = [];
  }

  for (const rawLine of rawText.split(/\r\n?|\n/)) {
    const line = rawLine.trim();
    if (!line) {
      // A copied author heading can be separated from the body by an empty line.
      if (lines.length) flush();
      continue;
    }
    if (NOISE_LINE.test(line)) continue;

    const match = line.match(AUTHOR_PREFIX);
    if (match && !PARAGRAPH_PREFIX.test(match[1])) {
      flush();
      author = match[1];
      if (match[2]) lines.push(match[2]);
    } else {
      lines.push(line);
    }
  }
  flush();
  return comments;
}

async function briefRanked(
  ranked: Array<{ comment: RawComment; score: number }>,
  limit: number,
): Promise<RankedComment[]> {
  return Promise.all(ranked.slice(0, Math.max(0, limit)).map(async ({ comment, score }) => {
    const [brief] = await readComments({ list: async () => [comment] }, '');
    return { ...brief, id: comment.id, rawText: comment.text, likes: comment.likes, score };
  }));
}

function rank(comments: RawComment[]) {
  return comments
    .map((comment) => ({ ...comment, text: sanitizeZhihuText(comment.text) }))
    .filter((comment) => shouldKeep(comment) && !isDistressingExternalText(comment.text))
    .map((comment) => ({ comment, score: scoreComment(comment) }))
    .sort((a, b) => b.score - a.score);
}

export function createCommentManager(deps: { cli?: ZhihuCli; demoFixturePath?: string } = {}) {
  const cli = deps.cli ?? createZhihuCli();
  const demo = new MockCommentSource(deps.demoFixturePath);
  let pasted: RawComment[] = [];

  function getPastedComments(): RawComment[] {
    return pasted.map((comment) => ({ ...comment }));
  }

  async function fetchLive(contentUrl?: string): Promise<RawComment[]> {
    if (contentUrl) return cli.meComments(contentUrl);
    const items = await cli.meContents(20);
    const commentable = items.filter((item) => item.ContentType !== 'question');
    if (!commentable.length) return [];
    const commented = commentable.filter((item) => item.CommentCount > 0);
    const urls = new Set((commented.length ? commented : commentable.slice(0, 3)).map((item) => item.Url));
    const requests = await Promise.allSettled([...urls].map((url) => cli.meComments(url)));
    const success = requests.flatMap((request) => request.status === 'fulfilled' ? request.value : []);
    const failed = requests.find((request) => request.status === 'rejected');
    if (!success.some(shouldKeep) && failed?.status === 'rejected') throw failed.reason;
    return success;
  }

  return {
    setPastedComments(rawText: string): RawComment[] {
      pasted = parsePastedComments(rawText);
      return getPastedComments();
    },
    getPastedComments,
    async fetchBestComments(opts: {
      mode?: CommentSourceMode;
      limit?: number;
      contentUrl?: string;
    } = {}): Promise<{
      mode: CommentSourceMode;
      fallbackUsed: boolean;
      sourceLabel: string;
      comments: RankedComment[];
    }> {
      const mode = opts.mode ?? 'cli';
      const limit = opts.limit ?? 1;
      if (mode === 'paste') {
        return { mode, fallbackUsed: false, sourceLabel: '粘贴评论', comments: await briefRanked(rank(pasted), limit) };
      }
      if (mode === 'demo') {
        return { mode, fallbackUsed: false, sourceLabel: '示例数据', comments: await briefRanked(rank(await demo.list()), limit) };
      }

      let reason = '当前账号暂无评论';
      let live: ReturnType<typeof rank> = [];
      try {
        const comments = await fetchLive(opts.contentUrl);
        live = rank(comments);
        if (comments.length) reason = '当前账号暂无可推荐的评论';
      } catch {
        reason = '知乎 CLI 暂不可用';
      }
      if (live.length) {
        return { mode, fallbackUsed: false, sourceLabel: '知乎创作者评论', comments: await briefRanked(live, limit) };
      }
      const pastedRanked = rank(pasted);
      if (pastedRanked.length) {
        return {
          mode: 'paste', fallbackUsed: true, sourceLabel: '粘贴评论（' + reason + '）',
          comments: await briefRanked(pastedRanked, limit),
        };
      }
      return {
        mode: 'demo', fallbackUsed: true, sourceLabel: '示例数据（' + reason + '）',
        comments: await briefRanked(rank(await demo.list()), limit),
      };
    },
  };
}
