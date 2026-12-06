import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { RawComment } from '../tools/readComments.js';
import { replaceZhihuStickers, sanitizeZhihuText } from './textClean.js';

export type ExecFn = (
  binPath: string,
  args: string[],
  options: { timeout: number; windowsHide: boolean },
) => Promise<string | { stdout: string }>;

export interface CacheStore {
  get<T>(key: string, maxAgeMs: number): T | null;
  set(key: string, val: unknown): void;
}

export interface ZhihuContentItem {
  ContentType: 'answer' | 'question' | 'article';
  Url: string;
  CreatedAt: number;
  LikeCount: number;
  CommentCount: number;
  FavoriteCount: number;
  Title: string;
  Summary: string;
}

export interface ZhihuRawComment extends RawComment {
  isReply?: boolean;
  replyTo?: string;
}

export interface ZhihuHotItem {
  Title: string;
  Url: string;
  ThumbnailUrl: string;
  Summary: string;
}

export interface ZhihuSearchItem {
  Title: string;
  ContentType: string;
  ContentID: string;
  ContentText: string;
  Url: string;
  CommentCount: number;
  VoteUpCount: number;
  AuthorName: string;
  CommentInfoList: Array<{ Content: string }>;
}

export interface ZhihuQuestionRecItem {
  Title: string;
  Url: string;
}

export interface ZhihuQuestionAnswerItem {
  ContentToken: string;
  Url: string;
  Summary: string;
}

export interface ZhihuZhidaAnswer {
  query: string;
  model: string;
  answer: string;
}

export interface ZhihuFavoriteItem {
  ContentType: string;
  Title: string;
  Url: string;
  Summary: string;
  AuthorName: string;
  LikeCount: number;
  CommentCount: number;
  FavoriteCount: number;
  FavlistTitle: string;
}

export interface ZhihuCreatorStats {
  viewCount: number;
  likeCount: number;
  upvoteCount: number;
  commentCount: number;
  publishCount: number;
  followerCount: number;
  answerCount: number;
  articleCount: number;
}

export interface ZhihuMeOverview {
  stats: ZhihuCreatorStats | null;
  favorites: ZhihuFavoriteItem[];
  contents: ZhihuContentItem[];
}

export interface ZhihuCli {
  meContents(limit?: number): Promise<ZhihuContentItem[]>;
  meComments(contentUrl: string, limit?: number): Promise<ZhihuRawComment[]>;
  hot(limit?: number): Promise<ZhihuHotItem[]>;
  searchZhihu(query: string, count?: number): Promise<ZhihuSearchItem[]>;
  // Injected clients can supply just the original methods.
  questionRecommend?(query?: string, count?: number): Promise<ZhihuQuestionRecItem[]>;
  questionAnswers?(questionUrl: string, limit?: number): Promise<ZhihuQuestionAnswerItem[]>;
  answerZhida?(query: string, model?: 'zhida-fast-1p5' | 'zhida-thinking-1p5'): Promise<ZhihuZhidaAnswer>;
  meFavoritesRecent?(limit?: number): Promise<ZhihuFavoriteItem[]>;
  meStats?(): Promise<ZhihuCreatorStats>;
  meOverview?(): Promise<ZhihuMeOverview>;
}

export class ZhihuCliError extends Error {
  constructor(message: string, readonly code?: number, cause?: unknown) {
    super(message, { cause });
    this.name = 'ZhihuCliError';
  }
}

const MINUTE = 60_000;
const READ_CACHE_TTL = 15 * MINUTE;
const DEFAULT_BINARY = process.env.ZHIHU_CLI_PATH?.trim()
  || (process.platform === 'win32' && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'ZhihuCLI', 'current', 'zhihu-cli.exe')
    : 'zhihu-cli');

const defaultExec: ExecFn = (binPath, args, options) => new Promise((resolve, reject) => {
  execFile(binPath, args, { ...options, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
    (error, stdout) => error ? reject(error) : resolve(stdout));
});

function memoryCache(): CacheStore {
  const entries = new Map<string, { value: unknown; storedAt: number }>();
  return {
    get<T>(key: string, maxAgeMs: number): T | null {
      const entry = entries.get(key);
      if (!entry) return null;
      if (Date.now() - entry.storedAt < maxAgeMs) return entry.value as T;
      entries.delete(key);
      return null;
    },
    set(key, value) {
      entries.set(key, { value, storedAt: Date.now() });
    },
  };
}

function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

function string(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function number(value: unknown): number {
  const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function id(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : string(value);
}

function timestamp(value: unknown): number {
  const numeric = number(value);
  if (numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric;
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)
    ? Date.parse(value) || 0
    : 0;
}

function flattenComments(items: unknown[]): ZhihuRawComment[] {
  const comments: ZhihuRawComment[] = [];

  function visit(entries: unknown[], path: string, parent?: ZhihuRawComment): void {
    entries.forEach((entry, index) => {
      const row = object(entry);
      if (!row) return;
      const position = path + (index + 1);
      const author = object(row.Author);
      const name = string(row.AuthorName) || string(row.Author) || string(author?.Name)
        || string(author?.AuthorName) || '匿名用户';
      const body = sanitizeZhihuText(string(row.Content) || string(row.Text), { stripHtml: true });
      const comment: ZhihuRawComment = {
        id: id(row.Id) || id(row.CommentId) || position,
        author: name,
        text: body,
        likes: number(row.LikeCount ?? row.VoteCount),
        ts: timestamp(row.CreatedAt ?? row.CreateTime),
      };
      if (parent) {
        comment.isReply = true;
        comment.replyTo = parent.id;
      }
      if (body) comments.push(comment);
      const replies = Array.isArray(row.ChildComments) && row.ChildComments.length
        ? row.ChildComments
        : row.Replies;
      if (Array.isArray(replies)) visit(replies, position + '-', comment);
    });
  }

  visit(items, 'comment-');
  return comments;
}

function parseJson(stdout: string, command: string): unknown {
  try {
    return JSON.parse(stdout.replace(/^\uFEFF/, ''));
  } catch (cause) {
    throw new ZhihuCliError('Invalid JSON from zhihu-cli ' + command, undefined, cause);
  }
}

function decodeData(stdout: string, command: string): Record<string, unknown> | undefined {
  const response = object(parseJson(stdout, command));
  if (typeof response?.Code !== 'number') {
    throw new ZhihuCliError('Missing numeric Code from zhihu-cli ' + command);
  }
  if (response.Code !== 0) {
    const detail = string(response.Message);
    throw new ZhihuCliError(
      'zhihu-cli ' + command + ' returned ' + response.Code + (detail ? ': ' + detail : ''),
      response.Code,
    );
  }
  return object(response.Data);
}

function decodeItems(stdout: string, command: string): unknown[] {
  const items = decodeData(stdout, command)?.Items;
  if (!Array.isArray(items)) throw new ZhihuCliError('Missing Data.Items from zhihu-cli ' + command);
  return items;
}

export function createZhihuCli(opts: {
  binPath?: string;
  exec?: ExecFn;
  cache?: CacheStore;
  timeoutMs?: number;
} = {}): Required<ZhihuCli> {
  const binPath = opts.binPath ?? process.env.ZHIHU_CLI_PATH ?? DEFAULT_BINARY;
  const exec = opts.exec ?? defaultExec;
  const cache = opts.cache ?? memoryCache();
  const timeout = opts.timeoutMs ?? 12_000;
  const inFlight = new Map<string, Promise<unknown>>();

  async function request<T>(
    args: string[],
    maxAge: number,
    decode: (stdout: string, command: string) => T,
    requestTimeout = timeout,
  ): Promise<T> {
    const key = JSON.stringify([binPath, ...args]);
    const cached = cache.get<T>(key, maxAge);
    if (cached !== null) return cached;
    const pending = inFlight.get(key);
    if (pending) return pending as Promise<T>;

    const firstFlag = args.findIndex((arg) => arg.startsWith('--'));
    const command = args.slice(0, firstFlag === -1 ? args.length : firstFlag).join(' ');
    const run = async () => {
      let result: Awaited<ReturnType<ExecFn>>;
      try {
        result = await exec(binPath, args, { timeout: requestTimeout, windowsHide: true });
      } catch (cause) {
        throw new ZhihuCliError('Could not run zhihu-cli ' + command, undefined, cause);
      }
      const value = decode(typeof result === 'string' ? result : result.stdout, command);
      cache.set(key, value);
      return value;
    };

    const result = run();
    inFlight.set(key, result);
    try {
      return await result;
    } finally {
      inFlight.delete(key);
    }
  }

  function requestItems<T>(args: string[], maxAge: number, normalize: (items: unknown[]) => T): Promise<T> {
    return request(args, maxAge, (stdout, command) => normalize(decodeItems(stdout, command)));
  }

  const cli: Required<ZhihuCli> = {
    meContents(limit = 10) {
      return requestItems(['me', 'contents', '--limit', String(limit)], READ_CACHE_TTL, (items) =>
        items.flatMap((item): ZhihuContentItem[] => {
          const row = object(item);
          const type = string(row?.ContentType).toLowerCase();
          const url = string(row?.Url);
          if (!row || !url || (type !== 'answer' && type !== 'question' && type !== 'article')) return [];
          return [{
            ContentType: type,
            Url: url,
            CreatedAt: number(row.CreatedAt),
            LikeCount: number(row.LikeCount),
            CommentCount: number(row.CommentCount),
            FavoriteCount: number(row.FavoriteCount),
            Title: string(row.Title),
            Summary: string(row.Summary),
          }];
        }));
    },
    meComments(contentUrl, limit = 20) {
      return requestItems(['me', 'comments', '--content-url', contentUrl, '--limit', String(limit)],
        30 * MINUTE, flattenComments);
    },
    hot(limit = 20) {
      return requestItems(['hot', '--limit', String(limit)], 20 * MINUTE, (items) =>
        items.flatMap((item): ZhihuHotItem[] => {
          const row = object(item);
          const title = replaceZhihuStickers(string(row?.Title));
          if (!row || !title) return [];
          return [{
            Title: title,
            Url: string(row.Url),
            ThumbnailUrl: string(row.ThumbnailUrl),
            Summary: sanitizeZhihuText(string(row.Summary), { stripHtml: true }),
          }];
        }));
    },
    searchZhihu(query, count = 5) {
      return requestItems(['search', 'zhihu', '--query', query, '--count', String(count)], READ_CACHE_TTL, (items) =>
        items.flatMap((item): ZhihuSearchItem[] => {
          const row = object(item);
          const title = replaceZhihuStickers(string(row?.Title));
          if (!row || !title) return [];
          return [{
            Title: title,
            ContentType: string(row.ContentType),
            ContentID: id(row.ContentID),
            ContentText: sanitizeZhihuText(string(row.ContentText), { stripHtml: true }),
            Url: string(row.Url),
            CommentCount: number(row.CommentCount),
            VoteUpCount: number(row.VoteUpCount),
            AuthorName: string(row.AuthorName),
            CommentInfoList: Array.isArray(row.CommentInfoList)
              ? row.CommentInfoList.flatMap((comment: unknown) => {
                const content = sanitizeZhihuText(string(object(comment)?.Content), { stripHtml: true });
                return content ? [{ Content: content }] : [];
              })
              : [],
          }];
        }));
    },
    questionRecommend(query, count = 5) {
      const args = ['question', 'recommend'];
      const trimmedQuery = query?.trim();
      if (trimmedQuery) args.push('--query', trimmedQuery);
      args.push('--count', String(count));
      return requestItems(args, READ_CACHE_TTL, (items) =>
        items.flatMap((item): ZhihuQuestionRecItem[] => {
          const row = object(item);
          const title = string(row?.Title);
          const url = string(row?.Url);
          return title && url ? [{ Title: title, Url: url }] : [];
        }));
    },
    questionAnswers(questionUrl, limit = 5) {
      return requestItems(['question', 'answers', '--question-url', questionUrl, '--limit', String(limit)],
        READ_CACHE_TTL, (items) => items.flatMap((item): ZhihuQuestionAnswerItem[] => {
          const row = object(item);
          const token = id(row?.ContentToken);
          const url = string(row?.Url);
          if (!token || !url) return [];
          return [{
            ContentToken: token,
            Url: url,
            Summary: sanitizeZhihuText(string(row?.Summary), { stripHtml: true }),
          }];
        }));
    },
    answerZhida(query, model = 'zhida-fast-1p5') {
      return request(['answer', '--query', query, '--model', model, '--output', 'json'],
        READ_CACHE_TTL, (stdout, command) => {
          const completion = object(parseJson(stdout, command));
          const choices = completion?.choices;
          const firstChoice = Array.isArray(choices) ? object(choices[0]) : undefined;
          const answer = object(firstChoice?.message)?.content;
          if (typeof answer !== 'string' || !answer.trim()) {
            throw new ZhihuCliError('Missing answer content from zhihu-cli ' + command);
          }
          return { query, model: string(completion?.model) || model, answer };
        }, Math.max(timeout, 30_000));
    },
    meFavoritesRecent(limit = 8) {
      return requestItems(['me', 'favorites', 'recent', '--limit', String(limit)], READ_CACHE_TTL, (items) =>
        items.flatMap((item): ZhihuFavoriteItem[] => {
          const row = object(item);
          const url = string(row?.Url);
          if (!row || !url) return [];
          const favlist = Array.isArray(row.Favlists) ? object(row.Favlists[0]) : undefined;
          return [{
            ContentType: string(row.ContentType),
            Title: string(row.Title),
            Url: url,
            Summary: string(row.Summary),
            AuthorName: string(object(row.Author)?.Name),
            LikeCount: number(row.LikeCount),
            CommentCount: number(row.CommentCount),
            FavoriteCount: number(row.FavoriteCount),
            FavlistTitle: string(favlist?.Title),
          }];
        }));
    },
    meStats() {
      return request(['me', 'stats'], READ_CACHE_TTL, (stdout, command) => {
        const data = decodeData(stdout, command);
        if (!data) throw new ZhihuCliError('Missing Data from zhihu-cli ' + command);
        const metrics = object(data.Metrics);
        const creations = object(data.CreationCounts);
        return {
          viewCount: number(metrics?.ViewCount),
          likeCount: number(metrics?.LikeCount),
          upvoteCount: number(metrics?.UpvoteCount),
          commentCount: number(metrics?.CommentCount),
          publishCount: number(metrics?.PublishCount),
          followerCount: number(object(data.Followers)?.Total),
          answerCount: number(creations?.Answer),
          articleCount: number(creations?.Article),
        };
      });
    },
    async meOverview() {
      const [stats, favorites, contents] = await Promise.allSettled([
        cli.meStats(), cli.meFavoritesRecent(8), cli.meContents(10),
      ]);
      return {
        stats: stats.status === 'fulfilled' ? stats.value : null,
        favorites: favorites.status === 'fulfilled' ? favorites.value : [],
        contents: contents.status === 'fulfilled' ? contents.value : [],
      };
    },
  };
  return cli;
}
