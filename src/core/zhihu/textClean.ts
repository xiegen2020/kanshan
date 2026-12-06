/**
 * 知乎社区文本与原生方括号表情清洗：
 * - 仅转换白名单内的知乎贴纸码（如 [捂脸]、[飙泪笑]、[doge]），不破坏草稿引用 [c01]、编号 [1] 或结构标注 [更新]/[图片]；
 * - 连续重复的同款贴纸自动收敛为最多 2 个，避免刷屏感；
 * - 同步处理知乎接口偶尔夹带的 HTML 实体与内联标签。
 */

export const ZHIHU_STICKER_MAP: Readonly<Record<string, string>> = Object.freeze({
  捂脸: '🤦',
  飙泪笑: '😂',
  笑哭: '😂',
  大笑: '😄',
  呲牙: '😁',
  微笑: '🙂',
  偷笑: '🤭',
  害羞: '😊',
  调皮: '😜',
  机智: '😏',
  滑稽: '😏',
  酷: '😎',
  发呆: '😶',
  白眼: '🙄',
  尴尬: '😅',
  惊讶: '😮',
  惊喜: '😲',
  思考: '🤔',
  吃瓜: '🍉',
  doge: '🐶',
  红心: '❤️',
  爱心: '❤️',
  比心: '🫶',
  心碎: '💔',
  玫瑰: '🌹',
  赞: '👍',
  赞同: '👍',
  点赞: '👍',
  鼓掌: '👏',
  握手: '🤝',
  抱抱: '🤗',
  拥抱: '🤗',
  拜托: '🙏',
  抱拳: '🙏',
  合十: '🙏',
  加油: '💪',
  干杯: '🍻',
  耶: '✌️',
  ok: '👌',
  好的: '👌',
  泪: '😢',
  流泪: '😢',
  难过: '😞',
  委屈: '🥺',
  可怜: '🥺',
  叹气: '😮‍💨',
  晕: '😵',
  生气: '😠',
  发怒: '😠',
  嘘: '🤫',
  哈欠: '🥱',
  打哈欠: '🥱',
  太阳: '☀️',
  月亮: '🌙',
  星星: '✨',
  蛋糕: '🎂',
  礼物: '🎁',
});

const STICKER_LOOKUP: ReadonlyMap<string, string> = new Map(
  Object.entries(ZHIHU_STICKER_MAP).map(([code, glyph]) => [code.toLowerCase(), glyph]),
);

const HTML_ENTITY_MAP: Readonly<Record<string, string>> = Object.freeze({
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
});

/** 仅匹配 1~6 个汉字或纯英文字母的半角方括号（自然跳过 [c01]、[1]、[ 注 ]、全角［注］） */
const STICKER_TOKEN_RE = /\[([\u4e00-\u9fffA-Za-z]{1,6})\]/g;
const HTML_ENTITY_RE = /&(?:nbsp|amp|lt|gt|quot|apos|#39);/gi;
const MAX_CONSECUTIVE_SAME_EMOJI = 2;

/** 把白名单知乎方括号表情替换为 Unicode 表情并限制连发刷屏，其余方括号原样保留 */
export function replaceZhihuStickers(text: string): string {
  if (!text || !text.includes('[')) return text;

  let result = '';
  let cursor = 0;
  let prevGlyph = '';
  let repeatRun = 0;

  for (const match of text.matchAll(STICKER_TOKEN_RE)) {
    const glyph = STICKER_LOOKUP.get(match[1].toLowerCase());
    if (!glyph) continue;

    const index = match.index ?? 0;
    const gap = text.slice(cursor, index);
    if (gap) {
      result += gap;
      prevGlyph = '';
      repeatRun = 0;
    }

    if (glyph === prevGlyph) {
      repeatRun += 1;
    } else {
      prevGlyph = glyph;
      repeatRun = 1;
    }
    if (repeatRun <= MAX_CONSECUTIVE_SAME_EMOJI) {
      result += glyph;
    }
    cursor = index + match[0].length;
  }

  return cursor === 0 ? text : result + text.slice(cursor);
}

/** 解码常见 HTML 实体并剥离知乎搜索摘录里的残留内联标签 */
export function stripZhihuMarkup(text: string): string {
  if (!text) return text;
  const withoutTags = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return withoutTags.replace(HTML_ENTITY_RE, (ent) => HTML_ENTITY_MAP[ent.toLowerCase()] ?? ent);
}

/** 统一清洗知乎社区文本（保留段落换行，去掉爬虫味标记与贴纸代码） */
export function sanitizeZhihuText(text: string, opts: { stripHtml?: boolean } = {}): string {
  if (!text) return '';
  const base = opts.stripHtml ? stripZhihuMarkup(text) : text;
  return replaceZhihuStickers(base)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
