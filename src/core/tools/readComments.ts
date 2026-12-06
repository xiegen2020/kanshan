import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface RawComment {
  id: string;
  author: string;
  text: string;
  likes: number;
  ts: number;
}

/** 可替换适配器：官方接口 / 用户粘贴 / mock，三种实现同一个接口（04 文档的降级路径） */
export interface CommentSource {
  list(contentId: string): Promise<RawComment[]>;
}

export interface BriefedComment {
  author: string;
  chars: number;
  gist: string;
  quote: string;
}

const EMPTY_WORDS = /^(感谢分享|学到了|谢谢|mark|收藏了|支持下|路过)[\s。！!.…]*$/i;
const BOILERPLATE = /感谢分享|学到了|谢谢分享|收藏了|支持下|mark一下|楼主好人/i;
const ARG_MARKS = /因为|所以|但是|反而|我试过|数据|举个例子|你说的/;
const ASK_MARKS = /问|怎么|为什么|是不是|能不能|吗|？|\?/;

export const MIN_CHARS = 15;
/** 夹着套话又没多少实质内容的，按长度阈值丢掉 */
export const BOILERPLATE_MAX = 40;

/** 先按规则砍掉 70%，再花 token（03 文档的价值筛选） */
export function shouldKeep(c: RawComment): boolean {
  const t = c.text.trim();
  if (t.length < MIN_CHARS) return false;
  if (EMPTY_WORDS.test(t)) return false;
  // "感谢分享，学到了，写得真好" 这种长一点的套话也要挡，但不能误杀长评论
  if (BOILERPLATE.test(t) && t.length < BOILERPLATE_MAX && !ARG_MARKS.test(t)) return false;
  // 纯表情 / 纯标点
  if (!/[\u4e00-\u9fa5a-zA-Z]/.test(t)) return false;
  return true;
}

export function scoreComment(c: RawComment): number {
  const len = Math.min(c.text.length / 800, 1);
  const arg = ARG_MARKS.test(c.text) ? 1 : 0;
  const likes = Math.min(c.likes / 100, 1);
  const ask = ASK_MARKS.test(c.text) ? 1 : 0;
  return 0.5 * len + 0.3 * arg + 0.15 * likes + 0.05 * ask;
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[。！？!?])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 引述时去掉"所以/那么/然后/但是"这类连接词，念出来才像人话 */
const LEADING_CONNECTIVE = /^(所以|那么|然后|但是|而且|不过|因为|其实)[，,、\s]*/;

function trimLeading(s: string): string {
  const t = s.replace(LEADING_CONNECTIVE, '').trim();
  // "我现在特别想问：你当时家里怎么同意的？" → 只留冒号后的真问题
  const parts = t.split('：');
  const tail = parts[parts.length - 1].trim();
  return parts.length > 1 && tail.length >= 6 ? tail : t;
}

function brief(c: RawComment): BriefedComment {
  const parts = sentences(c.text);
  const gist = trimLeading(parts[0] ?? c.text).slice(0, 60);
  const ask = parts.find((s) => ASK_MARKS.test(s));
  const quote = trimLeading(ask ?? parts[parts.length - 1] ?? c.text).slice(0, 80);
  return { author: c.author, chars: c.text.length, gist, quote };
}

/**
 * 报人不报数：一次只端上一条，其余压着。
 * 返回 0..k 条，永不含"条数"字段 —— 上层不许把它说成"你有 N 条评论"。
 */
export async function readComments(
  source: CommentSource,
  contentId: string,
  k = 1,
): Promise<BriefedComment[]> {
  const raw = await source.list(contentId);
  return raw
    .filter(shouldKeep)
    .map((c) => ({ c, s: scoreComment(c) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, Math.max(0, k))
    .map(({ c }) => brief(c));
}

const DEFAULT_FIXTURE = join(process.cwd(), 'fixtures', 'comments.json');

export class MockCommentSource implements CommentSource {
  constructor(private readonly fixturePath: string = DEFAULT_FIXTURE) {}

  async list(_contentId?: string): Promise<RawComment[]> {
    const raw = await readFile(this.fixturePath, 'utf8');
    return JSON.parse(raw) as RawComment[];
  }
}
