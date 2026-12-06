import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import type { TextGenClient } from '../persona.js';
import {
  COMIC_SIZES,
  detectBufferMime,
  extToMime,
  generateSeedreamImage,
  mimeToExt,
} from '../ai/imageGen.js';
import {
  TIME_PERIOD_LIGHTING,
  TIME_PERIOD_RANK,
  normalizeTimePeriod,
  planComicGrid,
  type ComicPagePlan,
  type DiaryComicLayout,
  type DiaryScheduleEvent,
  type TimePeriod,
} from './schedule.js';

export type DiaryComicStyle =
  | 'single-panel'
  | 'four-panel'
  | 'six-panel'
  | 'eight-panel'
  | 'multi-page';

export type JournalMood =
  | 'idle'
  | 'reading'
  | 'writing'
  | 'thinking'
  | 'celebrating'
  | 'eat'
  | 'sleeping';

export interface DiaryComicPanelItem {
  index: number;
  period: TimePeriod;
  text: string;
  sfx?: string;
}

export interface DiaryComicPageMeta {
  imageFile: string;
  cols: 1 | 2;
  rows: 1 | 2 | 3;
  panelItems: DiaryComicPanelItem[];
  prompt: string;
  source: 'seedream' | 'comic-svg';
  usedReference: boolean;
  createdAt: number;
}

export interface DiaryComicMeta {
  imageFile: string;
  style: DiaryComicStyle;
  title?: string;
  cols?: 1 | 2;
  rows?: number;
  panels: string[];
  panelItems?: DiaryComicPanelItem[];
  pages?: DiaryComicPageMeta[];
  prompt: string;
  source: 'seedream' | 'comic-svg';
  usedReference: boolean;
  createdAt: number;
}

export interface PaintedDiaryComicPage {
  buffer: Buffer;
  mime: string;
  ext: '.jpg' | '.png' | '.webp' | '.gif' | '.svg';
  cols: 1 | 2;
  rows: 1 | 2 | 3;
  pageStyle: 'single-panel' | 'four-panel' | 'six-panel';
  panelItems: DiaryComicPanelItem[];
  prompt: string;
  source: 'seedream' | 'comic-svg';
  usedReference: boolean;
  createdAt: number;
}

export interface PaintedDiaryComicSequence {
  style: DiaryComicStyle;
  title: string;
  cols: 1 | 2;
  totalRows: number;
  panelItems: DiaryComicPanelItem[];
  pages: PaintedDiaryComicPage[];
  createdAt: number;
}

/** 兼容单页调用的返回结构 */
export interface PaintedDiaryComic {
  buffer: Buffer;
  mime: string;
  ext: '.jpg' | '.png' | '.webp' | '.gif' | '.svg';
  style: DiaryComicStyle;
  title?: string;
  panels: string[];
  panelItems: DiaryComicPanelItem[];
  prompt: string;
  source: 'seedream' | 'comic-svg';
  usedReference: boolean;
  createdAt: number;
}

interface StoryboardPanelSpec {
  index: number;
  period: TimePeriod;
  text: string;
  sfx: string;
  scene: string;
}

const VALID_MOODS = new Set<JournalMood>([
  'idle',
  'reading',
  'writing',
  'thinking',
  'celebrating',
  'eat',
  'sleeping',
]);

/** 归一化历史/任意 mood 字符串到 7 个合法情绪枚举，避免手帐插画缺失 */
export function normalizeJournalMood(raw?: string | null): JournalMood {
  if (!raw) return 'idle';
  const lowered = raw.trim().toLowerCase();
  if (VALID_MOODS.has(lowered as JournalMood)) return lowered as JournalMood;
  if (lowered === 'happy' || lowered === 'excited' || lowered === 'joy') return 'celebrating';
  if (lowered === 'calm' || lowered === 'quiet' || lowered === 'neutral') return 'idle';
  if (lowered === 'sleep' || lowered === 'sleepy' || lowered === 'tired') return 'sleeping';
  if (lowered === 'think' || lowered === 'focus' || lowered === 'work') return 'thinking';
  if (lowered === 'write' || lowered === 'draft') return 'writing';
  if (lowered === 'read') return 'reading';
  return 'idle';
}

/** 结合日记正文、纸条墙、喂饭与盘面气氛推断当日看山情绪 */
export function inferDiaryMood(input: {
  content: string;
  notes?: string[];
  feeds?: string[];
  stockHint?: string;
  nowMs?: number;
}): JournalMood {
  const combined = `${input.content} ${(input.notes ?? []).join(' ')} ${input.stockHint ?? ''}`;
  const hour = new Date(input.nowMs ?? Date.now()).getHours();

  if (/(睡|夜深|歇着|晚安|打盹|困|眯一会)/.test(combined) || hour >= 23 || hour < 5) {
    return 'sleeping';
  }
  if (/(草稿|写完|起草|文章|改稿|大纲|回答|写了|成稿)/.test(combined)) {
    return 'writing';
  }
  if (/(评论|读完|念完|翻了字|热榜|知乎|划词|查了|资料)/.test(combined)) {
    return 'reading';
  }
  if (/(庆祝|开心|红得挺精神|顺手|搞定|完成|顺利|拿捏|突破|赢)/.test(combined)) {
    return 'celebrating';
  }
  if (/(思考|复盘|盘面|波动|偏绿|琢磨|问题|承诺|约好|计划|冷静)/.test(combined)) {
    return 'thinking';
  }
  if ((input.feeds?.length ?? 0) > 0 || /(鳕鱼|小银鱼|牛奶|吃|喂)/.test(combined)) {
    return 'eat';
  }
  return 'idle';
}

const KANSHAN_CHARACTER_ANCHOR =
  'Liu Kanshan, a cute minimalist white short-tailed arctic fox mascot with round snowy-white body, big smooth oval black nose, tiny black dot eyes, dark charcoal-black limbs and paws, pointy white ears, and a small fluffy white tail';

function pageStyleDirective(pageStyle: 'single-panel' | 'four-panel' | 'six-panel', isContinuation: boolean): string {
  const headerRule = isContinuation
    ? 'NO main title banner at the top (this is a seamless continuation comic page starting directly with the top panels, matching the exact border width, warm off-white paper color, and cel-shaded ink style of page 1)'
    : 'a neat handwritten comic header banner centered at the very top with comfortable breathing room';

  if (pageStyle === 'single-panel') {
    return `horizontal 4:3 landscape Japanese-Chinese slice-of-life single-panel manga illustration with generous environmental depth, crisp black ink frame border, warm pastel watercolor and cel-shading, subtle halftone comic screentone, ${headerRule}, neat white speech bubble and small top-left time-order pill tag with sharp, legible handwritten Simplified Chinese comic font, expressive comic motion lines, no garbled text, no watermarks`;
  }

  if (pageStyle === 'six-panel') {
    return `vertical 2:3 portrait Japanese-Chinese slice-of-life 6-panel (2 columns by 3 rows exact grid) comic page, ${headerRule}, six evenly sized vertical-friendly panels arranged strictly in 2 columns x 3 rows with crisp black ink panel borders and clean white gutters, each panel showing a compact top-left time-order pill badge and a clean white rounded speech bubble sitting neatly above the character, warm pastel watercolor and cel-shading, subtle manga screentone texture, sharp legible handwritten Simplified Chinese comic typography, no garbled background text, no watermarks`;
  }

  return `vertical 3:4 portrait Japanese-Chinese slice-of-life 4-panel (2 columns by 2 rows exact grid) comic page, ${headerRule}, four well-proportioned panels arranged strictly in 2 columns x 2 rows with crisp black ink panel borders and clean white gutters, each panel showing a compact top-left time-order pill badge and a clean white rounded speech bubble sitting neatly above the character, warm pastel watercolor and cel-shading, subtle manga screentone texture, sharp legible handwritten Simplified Chinese comic typography, no garbled background text, no watermarks`;
}

function sanitizeSvgText(text: string): string {
  return text.replace(/[<>&"']/g, '').trim();
}

function truncateText(text: string, maxChars: number): string {
  const chars = [...text.trim()];
  return chars.length <= maxChars ? text.trim() : `${chars.slice(0, maxChars - 1).join('')}…`;
}

function formatPanelNum(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatPanelCaption(item: Pick<DiaryComicPanelItem, 'period' | 'text'>): string {
  return `${item.period} · ${item.text}`;
}

function defaultPeriodSequence(count: number, startNumber: number): TimePeriod[] {
  if (count === 1) return ['傍晚'];
  if (startNumber > 1) {
    // 续页偏向下午/傍晚/晚上/深夜推进
    const later: TimePeriod[] = ['下午', '傍晚', '晚上', '晚上', '深夜', '深夜'];
    return Array.from({ length: count }, (_, idx) => later[Math.min(idx, later.length - 1)]);
  }
  if (count === 4) return ['上午', '中午', '下午', '晚上'];
  if (count === 6) return ['清晨', '上午', '中午', '下午', '傍晚', '晚上'];
  const full: TimePeriod[] = ['清晨', '上午', '上午', '中午', '下午', '下午', '傍晚', '晚上', '晚上', '深夜'];
  return Array.from({ length: count }, (_, idx) => full[Math.min(Math.floor((idx * full.length) / count), full.length - 1)]);
}

function sceneFromEventText(text: string, mood: JournalMood, period: TimePeriod): string {
  const light = TIME_PERIOD_LIGHTING[period];
  if (/(鳕鱼|银鱼|牛奶|吃|喂|饭|餐|咖啡|茶)/.test(text)) {
    return `Liu Kanshan happily enjoying a cozy snack or warm drink on the wooden desk, ${light}`;
  }
  if (/(草稿|写|改稿|文章|回答|大纲|笔记)/.test(text)) {
    return `Liu Kanshan focused on writing with a fountain pen and notebook beside a laptop, ${light}`;
  }
  if (/(评论|搜|查|资料|热榜|知乎|读|看书)/.test(text)) {
    return `Liu Kanshan leaning toward the glowing monitor browsing notes and articles attentively, ${light}`;
  }
  if (/(复盘|盘面|持仓|操作|计划)/.test(text)) {
    return `Liu Kanshan resting chin on black paws thoughtfully reviewing charts and notes, ${light}`;
  }
  if (/(睡|晚安|歇着|深夜|灯)/.test(text) || period === '深夜') {
    return `Liu Kanshan curled peacefully under a light blanket beside a dim desk lamp, ${light}`;
  }
  if (mood === 'celebrating') {
    return `Liu Kanshan raising its short black paws cheerfully beside tidy notes, ${light}`;
  }
  return `Liu Kanshan sitting calmly at the cozy desk keeping quiet company, ${light}`;
}

function buildFallbackFullStoryboard(opts: {
  date: string;
  diaryContent: string;
  mood: JournalMood;
  events: DiaryScheduleEvent[];
  totalPanels: number;
  startNumber: number;
  existingTitle?: string;
}): { title: string; items: StoryboardPanelSpec[] } {
  const title = opts.existingTitle?.trim() || '看山今日小记';
  const cleanDiary = opts.diaryContent.replace(/^\d{2}-\d{2}\s+/, '').trim() || '安静趴在桌边陪着过完今天';
  const periods = defaultPeriodSequence(opts.totalPanels, opts.startNumber);
  const sfxPool = ['滴答', '哒哒', '哗啦', '呼—', '唰唰', '静默'];

  const items: StoryboardPanelSpec[] = [];
  for (let i = 0; i < opts.totalPanels; i++) {
    const num = opts.startNumber + i;
    const ev = opts.events[i];
    if (ev) {
      const period = ev.period;
      const text = truncateText(ev.text.replace(/^日程约定：|^收盘复盘：|^写作草稿/, ''), 11);
      items.push({
        index: num,
        period,
        text,
        sfx: sfxPool[i % sfxPool.length],
        scene: sceneFromEventText(ev.text, opts.mood, period),
      });
    } else if (i === opts.totalPanels - 1) {
      const period = periods[i] ?? '晚上';
      items.push({
        index: num,
        period,
        text: truncateText(cleanDiary, 11),
        sfx: '静默',
        scene: sceneFromEventText(cleanDiary, opts.mood, period),
      });
    } else {
      const period = periods[i] ?? '下午';
      const fillerTexts: Record<TimePeriod, string> = {
        清晨: '拉开窗帘泡热茶',
        上午: '把茶杯挪近半寸',
        中午: '午间伸个大懒腰',
        下午: '桌边理顺零碎念头',
        傍晚: '看窗外光线变暖',
        晚上: '把今日纸条折整齐',
        深夜: '亮着小灯提醒早睡',
      };
      const text = fillerTexts[period];
      items.push({
        index: num,
        period,
        text,
        sfx: sfxPool[i % sfxPool.length],
        scene: sceneFromEventText(text, opts.mood, period),
      });
    }
  }

  // 确保严格按时间顺序（若用户提供事件跨度较大，强制后格时段不倒流）
  for (let i = 1; i < items.length; i++) {
    if (TIME_PERIOD_RANK[items[i].period] < TIME_PERIOD_RANK[items[i - 1].period]) {
      items[i].period = items[i - 1].period;
    }
  }

  return { title, items };
}

function buildPageVisualPrompt(opts: {
  date: string;
  title: string;
  pagePlan: ComicPagePlan;
  items: StoryboardPanelSpec[];
}): string {
  const shortDate = opts.date.slice(5).replace('-', '.');
  const cleanTitle = truncateText(opts.title.replace(/["'“”《》]/g, ''), 10) || '看山今日小记';
  const directive = pageStyleDirective(opts.pagePlan.pageStyle, opts.pagePlan.isContinuation);

  if (opts.pagePlan.pageStyle === 'single-panel') {
    const p = opts.items[0];
    const badge = `${formatPanelNum(p.index)} ${p.period}`;
    const cap = truncateText(p.text.replace(/["'“”]/g, ''), 12);
    const fx = p.sfx ? ` One tiny floating SFX "${truncateText(p.sfx, 4)}" outside the bubble.` : '';
    const header = opts.pagePlan.isContinuation ? '' : `Top header banner text: "${cleanTitle} · ${shortDate}". `;
    return (
      `${KANSHAN_CHARACTER_ANCHOR}. ${p.scene}. ` +
      `${header}Top-left small rounded pill time badge displaying exact Chinese text "${badge}". ` +
      `One clean white speech bubble displaying exact Simplified Chinese text "${cap}".${fx} ` +
      `Keep background screens and props free of garbled text. ${directive}`
    );
  }

  const slotLabels =
    opts.pagePlan.pageStyle === 'six-panel'
      ? [
        'Row 1 Left panel',
        'Row 1 Right panel',
        'Row 2 Left panel',
        'Row 2 Right panel',
        'Row 3 Left panel',
        'Row 3 Right panel',
      ]
      : [
        'Top-left panel',
        'Top-right panel',
        'Bottom-left panel',
        'Bottom-right panel',
      ];

  const panelBlocks = opts.items.slice(0, slotLabels.length).map((p, idx) => {
    const slot = slotLabels[idx];
    const badge = `${formatPanelNum(p.index)} ${p.period}`;
    const cap = truncateText(p.text.replace(/["'“”]/g, ''), 14);
    const fx = p.sfx
      ? `, tiny floating SFX "${truncateText(p.sfx, 4)}" placed outside the bubble (never repeat SFX inside the bubble)`
      : '';
    return `${slot}: [${badge}] ${p.scene}; small top-left rounded pill time tag reading "${badge}", one white speech bubble reading "${cap}"${fx}`;
  });

  const headerLine = opts.pagePlan.isContinuation
    ? `Seamless continuation comic page with NO top title banner. Strictly follow left-to-right, top-to-bottom chronological order.`
    : `Top header banner displaying exact Simplified Chinese title "${cleanTitle} · ${shortDate}". Strictly follow left-to-right, top-to-bottom chronological order.`;

  return (
    `${opts.pagePlan.cols} columns by ${opts.pagePlan.rows} rows comic page featuring ${KANSHAN_CHARACTER_ANCHOR}. ` +
    `${headerLine} ${panelBlocks.join('. ')}. ` +
    `Keep background monitors, packages, and small props free of garbled characters. Every Chinese character in the title, time badges, and speech bubbles must be sharp, accurate, and easy to read. ` +
    `${directive}`
  );
}

/** 离线或生图 API 不可用时的漫画风兜底 SVG（支持单格 4:3、2×2 3:4、2×3 2:3 及续页无标题版） */
export function renderDiaryComicFallbackSvg(opts: {
  date: string;
  title?: string;
  panelItems: DiaryComicPanelItem[];
  mood: JournalMood;
  pageStyle: 'single-panel' | 'four-panel' | 'six-panel';
  isContinuation?: boolean;
}): string {
  const safeDate = sanitizeSvgText(opts.date);
  const safeTitle = sanitizeSvgText(opts.title || '刘看山的日程漫画');
  const palettes: Record<JournalMood, [string, string, string, string]> = {
    idle: ['#FAF5EB', '#EBF2FA', '#4B79B8', '#1F2430'],
    reading: ['#F7F3E8', '#E5EEF8', '#2F6FB6', '#1E2430'],
    writing: ['#FCF5E8', '#F2E7D8', '#C67B3E', '#231F20'],
    thinking: ['#F3F4F8', '#E2E8F5', '#5C6F9C', '#1D2330'],
    celebrating: ['#FFF5E8', '#FCE4D4', '#D96B43', '#231F20'],
    eat: ['#F9F6EC', '#E3F1EC', '#3C8C7E', '#1E2625'],
    sleeping: ['#ECEEF7', '#D6DCEE', '#4F5E8E', '#1B2030'],
  };
  const [paper, panelBg, accent, ink] = palettes[opts.mood] ?? palettes.idle;

  const periodBg: Record<TimePeriod, string> = {
    清晨: '#EEF4FA',
    上午: panelBg,
    中午: '#FFF9EE',
    下午: '#FCF3E6',
    傍晚: '#FBECE2',
    晚上: '#ECEFF8',
    深夜: '#E2E7F4',
  };

  const foxMini = (cx: number, cy: number, variant: number, scale = 1) => {
    const v = variant % 4;
    const eyes =
      v === 2
        ? `<path d="M-12 -4 Q-8 -9 -4 -4" fill="none" stroke="${ink}" stroke-width="2.5" stroke-linecap="round"/>
           <path d="M4 -4 Q8 -9 12 -4" fill="none" stroke="${ink}" stroke-width="2.5" stroke-linecap="round"/>`
        : v === 3
          ? `<line x1="-13" y1="-4" x2="-5" y2="-4" stroke="${ink}" stroke-width="2.5" stroke-linecap="round"/>
             <line x1="5" y1="-4" x2="13" y2="-4" stroke="${ink}" stroke-width="2.5" stroke-linecap="round"/>`
          : `<circle cx="-9" cy="-5" r="2.8" fill="${ink}"/>
             <circle cx="9" cy="-5" r="2.8" fill="${ink}"/>`;
    const prop =
      v === 0
        ? `<rect x="26" y="18" width="22" height="16" rx="4" fill="#FFFFFF" stroke="${ink}" stroke-width="2.2"/>
           <path d="M48 22 Q54 22 54 26 Q54 30 48 30" fill="none" stroke="${ink}" stroke-width="2.2"/>
           <path d="M33 13 Q35 8 33 4 M40 13 Q42 8 40 4" fill="none" stroke="${accent}" stroke-width="1.8" stroke-linecap="round"/>`
        : v === 1
          ? `<rect x="-56" y="8" width="26" height="30" rx="3" fill="#FFFDF8" stroke="${ink}" stroke-width="2.2"/>
             <line x1="-51" y1="16" x2="-35" y2="16" stroke="${accent}" stroke-width="2"/>
             <line x1="-51" y1="23" x2="-37" y2="23" stroke="${ink}" stroke-width="1.6" opacity="0.5"/>
             <line x1="-51" y1="30" x2="-39" y2="30" stroke="${ink}" stroke-width="1.6" opacity="0.5"/>`
          : v === 2
            ? `<ellipse cx="42" cy="28" rx="16" ry="7" fill="${accent}" opacity="0.25"/>
               <path d="M28 24 Q42 15 54 24 Q42 33 28 24 Z" fill="#DDEAF7" stroke="${ink}" stroke-width="2.2"/>
               <polygon points="54,24 62,19 62,29" fill="#DDEAF7" stroke="${ink}" stroke-width="2.2" stroke-linejoin="round"/>`
            : `<circle cx="44" cy="-24" r="14" fill="#FFF6D6" stroke="${ink}" stroke-width="2"/>
               <circle cx="49" cy="-27" r="12" fill="#E2E7F4"/>`;
    return `<g transform="translate(${cx}, ${cy}) scale(${scale})">
      <ellipse cx="0" cy="40" rx="32" ry="8" fill="${accent}" opacity="0.16"/>
      ${prop}
      <circle cx="28" cy="24" r="9" fill="#FFFFFF" stroke="${ink}" stroke-width="2.6"/>
      <path d="M-22 -4 C-24 -26 -10 -34 0 -34 C10 -34 24 -26 22 -4 L28 32 C29 39 22 42 0 42 C-22 42 -29 39 -28 32 Z" fill="#FFFFFF" stroke="${ink}" stroke-width="2.8"/>
      <polygon points="-18,-22 -12,-42 -2,-28" fill="#FFFFFF" stroke="${ink}" stroke-width="2.8" stroke-linejoin="round"/>
      <polygon points="18,-22 12,-42 2,-28" fill="#FFFFFF" stroke="${ink}" stroke-width="2.8" stroke-linejoin="round"/>
      ${eyes}
      <ellipse cx="0" cy="7" rx="8.5" ry="6.8" fill="${ink}"/>
      <ellipse cx="-16" cy="39" rx="6" ry="3.5" fill="${ink}"/>
      <ellipse cx="16" cy="39" rx="6" ry="3.5" fill="${ink}"/>
    </g>`;
  };

  if (opts.pageStyle === 'single-panel') {
    const p = opts.panelItems[0] ?? { index: 1, period: '傍晚' as TimePeriod, text: '刘看山安静趴在桌边记下今天。' };
    const caption = sanitizeSvgText(truncateText(p.text, 24));
    const badge = sanitizeSvgText(`${formatPanelNum(p.index)} ${p.period}`);
    const variant = opts.mood === 'eat' ? 2 : opts.mood === 'sleeping' ? 3 : opts.mood === 'reading' || opts.mood === 'writing' ? 1 : 0;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
      <defs>
        <pattern id="tone" width="12" height="12" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r="1.2" fill="${accent}" opacity="0.18"/>
        </pattern>
      </defs>
      <rect width="800" height="600" fill="${paper}"/>
      <rect x="28" y="28" width="744" height="544" rx="10" fill="${periodBg[p.period]}" stroke="${ink}" stroke-width="4"/>
      <rect x="28" y="28" width="744" height="230" rx="10" fill="url(#tone)"/>
      <path d="M28 415 L772 415 L772 572 L28 572 Z" fill="#FFFFFF" opacity="0.72"/>
      <line x1="28" y1="415" x2="772" y2="415" stroke="${ink}" stroke-width="2.6"/>
      ${foxMini(400, 340, variant, 2.05)}
      <rect x="52" y="48" width="220" height="34" rx="8" fill="#FFFFFF" stroke="${ink}" stroke-width="2.4"/>
      <text x="162" y="70" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="14" font-weight="700" fill="${ink}">${badge} · ${safeDate} 漫画日记</text>
      <rect x="76" y="492" width="648" height="52" rx="10" fill="#FFFFFF" stroke="${ink}" stroke-width="2.4"/>
      <text x="400" y="524" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="19" font-weight="600" fill="${ink}">${caption}</text>
    </svg>`;
  }

  const rows = opts.pageStyle === 'six-panel' ? 3 : 2;
  const headerH = opts.isContinuation ? 24 : 92;
  const panelW = 406;
  const panelH = rows === 3 ? 404 : 516;
  const gapX = 24;
  const gapY = 24;
  const padX = 32;
  const totalW = padX * 2 + panelW * 2 + gapX; // 900
  const totalH = headerH + rows * panelH + (rows - 1) * gapY + 32;

  const panelsSvg = opts.panelItems
    .slice(0, rows * 2)
    .map((item, idx) => {
      const r = Math.floor(idx / 2);
      const c = idx % 2;
      const x = padX + c * (panelW + gapX);
      const y = headerH + r * (panelH + gapY);
      const badge = sanitizeSvgText(`${formatPanelNum(item.index)} · ${item.period}`);
      const cap = sanitizeSvgText(truncateText(item.text, 16));
      const bg = periodBg[item.period] ?? panelBg;
      const foxY = y + Math.round(panelH * 0.66);
      const floorY = y + Math.round(panelH * 0.78);
      const scale = rows === 3 ? 1.42 : 1.72;
      return `<g>
        <rect x="${x}" y="${y}" width="${panelW}" height="${panelH}" rx="10" fill="${bg}" stroke="${ink}" stroke-width="3.6"/>
        <rect x="${x}" y="${y}" width="${panelW}" height="${Math.round(panelH * 0.34)}" rx="10" fill="url(#tone)"/>
        <line x1="${x}" y1="${floorY}" x2="${x + panelW}" y2="${floorY}" stroke="${ink}" stroke-width="2.2" opacity="0.65"/>
        <rect x="${x + 14}" y="${y + 14}" width="108" height="28" rx="14" fill="#FFFFFF" stroke="${ink}" stroke-width="2.2"/>
        <text x="${x + 68}" y="${y + 33}" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="13" font-weight="700" fill="${ink}">${badge}</text>
        <rect x="${x + 18}" y="${y + 54}" width="${panelW - 36}" height="44" rx="16" fill="#FFFFFF" stroke="${ink}" stroke-width="2.2"/>
        <text x="${x + Math.round(panelW / 2)}" y="${y + 82}" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="16" font-weight="600" fill="${ink}">${cap}</text>
        ${foxMini(x + Math.round(panelW / 2), foxY, idx, scale)}
      </g>`;
    })
    .join('\n');

  const headerSvg = opts.isContinuation
    ? ''
    : `<rect x="210" y="22" width="480" height="48" rx="24" fill="#F4E3BC" opacity="0.9"/>
       <text x="450" y="54" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="24" font-weight="700" fill="${ink}">${safeTitle} · ${safeDate}</text>
       <text x="868" y="52" text-anchor="end" font-family="ui-monospace, Consolas, monospace" font-size="13" fill="${accent}">KANSHAN ${rows === 3 ? '6-KOMA' : '4-KOMA'}</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}">
    <defs>
      <pattern id="tone" width="12" height="12" patternUnits="userSpaceOnUse">
        <circle cx="3" cy="3" r="1.2" fill="${accent}" opacity="0.18"/>
      </pattern>
    </defs>
    <rect width="${totalW}" height="${totalH}" fill="${paper}"/>
    ${headerSvg}
    ${panelsSvg}
  </svg>`;
}

function loadReferenceImageDataUrl(referenceImagePath?: string): string | undefined {
  if (!referenceImagePath || !existsSync(referenceImagePath)) return undefined;
  try {
    const buf = readFileSync(referenceImagePath);
    if (!buf.length) return undefined;
    const mime = detectBufferMime(buf);
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return undefined;
  }
}

async function expandStoryboardWithLlm(opts: {
  llm?: TextGenClient | null;
  date: string;
  diaryContent: string;
  mood: JournalMood;
  events: DiaryScheduleEvent[];
  totalPanels: number;
  startNumber: number;
  existingTitle?: string;
  stockHint?: string;
}): Promise<{ title: string; items: StoryboardPanelSpec[] }> {
  const fallback = buildFallbackFullStoryboard(opts);
  if (!opts.llm) return fallback;

  try {
    const timelineLines = opts.events.length
      ? opts.events.map((ev, idx) => `${idx + 1}. [${ev.period}] ${ev.text}`).join('\n')
      : `1. [傍晚] ${opts.diaryContent}`;

    const system =
      '你是知乎吉祥物刘看山（短尾巴白北极狐）的漫画编剧兼分镜师。' +
      '根据今天按时间顺序排列的用户真实日程，创作一套温柔、有冷幽默与画面感的连续格漫画脚本。' +
      '硬规则：必须严格按时间先后顺序推进（清晨→上午→中午→下午→傍晚→晚上→深夜，不得倒流）；第三人称，不用“我”，不用“啦哦呀呢”卖萌词，不写股票金额与荐股。' +
      '为保证漫画中文气泡锐利零错字，每格 text 必须在 5-10 个汉字之间，sfx 为 2 个汉字拟声词，period 只能从 清晨/上午/中午/下午/傍晚/晚上/深夜 中选择。' +
      '返回纯 JSON：{"title":"漫画短标题(4-7字)","panels":[{"period":"上午","text":"气泡短句(5-10字)","sfx":"滴答","scene":"English manga scene description with lighting"}]}';

    const prompt = [
      `日期：${opts.date}`,
      opts.existingTitle ? `沿用漫画标题：${opts.existingTitle}` : '',
      `今日一行日记：${opts.diaryContent}`,
      `整体情绪：${opts.mood}`,
      `今日真实日程时间线（按时间先后）：\n${timelineLines}`,
      opts.stockHint ? `今日盘面气氛：${opts.stockHint}` : '',
      `请输出严格 JSON，panels 数组长度必须恰好为 ${opts.totalPanels}（编号从 ${opts.startNumber} 到 ${opts.startNumber + opts.totalPanels - 1}），每一格对应顺时间推进的一个节点。`,
    ]
      .filter(Boolean)
      .join('\n');

    const raw = await opts.llm.complete({
      system,
      prompt,
      temperature: 0.72,
      maxTokens: Math.min(1400, 180 + opts.totalPanels * 130),
    });
    const cleaned = raw.trim().replace(/^```[a-z]*\s*|\s*```$/gi, '');
    const parsed = JSON.parse(cleaned) as {
      title?: unknown;
      panels?: Array<{ period?: unknown; text?: unknown; sfx?: unknown; scene?: unknown }>;
    };

    const title =
      opts.existingTitle?.trim() ||
      (typeof parsed.title === 'string' && parsed.title.trim() ? truncateText(parsed.title.trim(), 10) : fallback.title);

    if (!Array.isArray(parsed.panels) || parsed.panels.length < opts.totalPanels) {
      return { title, items: fallback.items };
    }

    const items: StoryboardPanelSpec[] = [];
    for (let i = 0; i < opts.totalPanels; i++) {
      const p = parsed.panels[i];
      const fb = fallback.items[i];
      const period = normalizeTimePeriod(typeof p?.period === 'string' ? p.period : undefined) ?? fb.period;
      const text = typeof p?.text === 'string' && p.text.trim() ? truncateText(p.text.trim().replace(/[…]+$/, ''), 14) : fb.text;
      const sfx = typeof p?.sfx === 'string' && p.sfx.trim() ? truncateText(p.sfx.trim(), 4) : fb.sfx;
      const rawScene = typeof p?.scene === 'string' && p.scene.trim().length >= 12 ? p.scene.trim() : fb.scene;
      const scene = rawScene.includes('light') || rawScene.includes('sun') || rawScene.includes('lamp')
        ? rawScene
        : `${rawScene}, ${TIME_PERIOD_LIGHTING[period]}`;
      items.push({
        index: opts.startNumber + i,
        period,
        text,
        sfx,
        scene,
      });
    }

    // 保证时段严格单调不倒流
    for (let i = 1; i < items.length; i++) {
      if (TIME_PERIOD_RANK[items[i].period] < TIME_PERIOD_RANK[items[i - 1].period]) {
        items[i].period = items[i - 1].period;
      }
    }

    return { title, items };
  } catch {
    return fallback;
  }
}

async function renderSingleComicPage(opts: {
  date: string;
  title: string;
  mood: JournalMood;
  pagePlan: ComicPagePlan;
  items: StoryboardPanelSpec[];
  arkApiKey?: string;
  imageModel?: string;
  referenceImageDataUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<PaintedDiaryComicPage> {
  const visualPrompt = buildPageVisualPrompt({
    date: opts.date,
    title: opts.title,
    pagePlan: opts.pagePlan,
    items: opts.items,
  });
  const panelItems: DiaryComicPanelItem[] = opts.items.map(({ index, period, text, sfx }) => ({
    index,
    period,
    text,
    ...(sfx ? { sfx } : {}),
  }));

  const generated = await generateSeedreamImage({
    arkApiKey: opts.arkApiKey,
    prompt: visualPrompt,
    imageModel: opts.imageModel,
    sizes: COMIC_SIZES[opts.pagePlan.pageStyle],
    referenceImageDataUrl: opts.referenceImageDataUrl,
    referencePromptPrefix:
      'Keep the exact same white short-tailed arctic fox character appearance (round white body, big oval black nose, tiny dot eyes, black limbs, short fluffy tail) from the reference image. ',
    fetchFn: opts.fetchFn,
  });

  if (generated?.b64) {
    const buffer = Buffer.from(generated.b64, 'base64');
    return {
      buffer,
      mime: generated.mime,
      ext: mimeToExt(generated.mime),
      cols: opts.pagePlan.cols,
      rows: opts.pagePlan.rows,
      pageStyle: opts.pagePlan.pageStyle,
      panelItems,
      prompt: visualPrompt,
      source: 'seedream',
      usedReference: generated.usedReference,
      createdAt: Date.now(),
    };
  }

  if (generated?.url) {
    try {
      const fetchFn = opts.fetchFn ?? globalThis.fetch;
      const imgRes = await fetchFn(generated.url);
      if (imgRes.ok) {
        const buffer = Buffer.from(await imgRes.arrayBuffer());
        const mime = detectBufferMime(buffer);
        return {
          buffer,
          mime,
          ext: mimeToExt(mime),
          cols: opts.pagePlan.cols,
          rows: opts.pagePlan.rows,
          pageStyle: opts.pagePlan.pageStyle,
          panelItems,
          prompt: visualPrompt,
          source: 'seedream',
          usedReference: generated.usedReference,
          createdAt: Date.now(),
        };
      }
    } catch {
      // 下载远端图失败则走本地漫画 SVG 兜底
    }
  }

  const svg = renderDiaryComicFallbackSvg({
    date: opts.date,
    title: opts.title,
    panelItems,
    mood: opts.mood,
    pageStyle: opts.pagePlan.pageStyle,
    isContinuation: opts.pagePlan.isContinuation,
  });
  return {
    buffer: Buffer.from(svg, 'utf8'),
    mime: 'image/svg+xml',
    ext: '.svg',
    cols: opts.pagePlan.cols,
    rows: opts.pagePlan.rows,
    pageStyle: opts.pagePlan.pageStyle,
    panelItems,
    prompt: visualPrompt,
    source: 'comic-svg',
    usedReference: false,
    createdAt: Date.now(),
  };
}

/** 根据日程时间线生成单页或多页连续高清漫画（支持 1×1 / 2×2 / 2×3 / 2×4 / 2×N 与续画追加） */
export async function paintDiaryComicSequence(opts: {
  date: string;
  diaryContent: string;
  mood?: string;
  scheduleEvents?: DiaryScheduleEvent[];
  notes?: string[];
  feeds?: string[];
  stockHint?: string;
  layout?: DiaryComicLayout;
  startNumber?: number;
  isContinuation?: boolean;
  existingTitle?: string;
  llm?: TextGenClient | null;
  arkApiKey?: string;
  imageModel?: string;
  referenceImagePath?: string;
  fetchFn?: typeof fetch;
}): Promise<PaintedDiaryComicSequence> {
  const mood = normalizeJournalMood(opts.mood);
  const events: DiaryScheduleEvent[] = opts.scheduleEvents?.length
    ? opts.scheduleEvents
    : [
      ...(opts.notes ?? []).filter((n) => n.trim()).map((text, idx) => ({
        id: `note-${idx}`,
        period: (['上午', '中午', '下午', '傍晚', '晚上'] as const)[Math.min(idx, 4)],
        text: text.trim(),
        source: 'memory' as const,
      })),
      ...(opts.feeds ?? []).filter((f) => f.trim()).map((food, idx) => ({
        id: `feed-${idx}`,
        period: '中午' as const,
        text: `吃了${food.trim()}`,
        source: 'feed' as const,
      })),
    ];

  const grid = planComicGrid({
    eventCount: events.length || 1,
    layout: opts.layout ?? 'auto',
    startNumber: opts.startNumber ?? 1,
    isContinuation: opts.isContinuation ?? false,
  });

  const { title, items } = await expandStoryboardWithLlm({
    llm: opts.llm,
    date: opts.date,
    diaryContent: opts.diaryContent,
    mood,
    events,
    totalPanels: grid.totalPanels,
    startNumber: opts.startNumber ?? 1,
    existingTitle: opts.existingTitle,
    stockHint: opts.stockHint,
  });

  const referenceImageDataUrl = loadReferenceImageDataUrl(opts.referenceImagePath);
  const pages: PaintedDiaryComicPage[] = [];
  let offset = 0;

  for (const pagePlan of grid.pages) {
    const slice = items.slice(offset, offset + pagePlan.panelCount);
    offset += pagePlan.panelCount;
    const page = await renderSingleComicPage({
      date: opts.date,
      title,
      mood,
      pagePlan,
      items: slice,
      arkApiKey: opts.arkApiKey,
      imageModel: opts.imageModel,
      referenceImageDataUrl,
      fetchFn: opts.fetchFn,
    });
    pages.push(page);
  }

  return {
    style: grid.layoutStyle,
    title,
    cols: grid.cols,
    totalRows: grid.totalRows,
    panelItems: pages.flatMap((p) => p.panelItems),
    pages,
    createdAt: Date.now(),
  };
}

/** 兼容单页调用接口（默认 2×2 四格或指定 single-panel / six-panel） */
export async function paintDiaryComic(opts: {
  date: string;
  diaryContent: string;
  mood?: string;
  scheduleEvents?: DiaryScheduleEvent[];
  notes?: string[];
  feeds?: string[];
  stockHint?: string;
  style?: 'four-panel' | 'six-panel' | 'single-panel';
  llm?: TextGenClient | null;
  arkApiKey?: string;
  imageModel?: string;
  referenceImagePath?: string;
  fetchFn?: typeof fetch;
}): Promise<PaintedDiaryComic> {
  const layout: DiaryComicLayout =
    opts.style === 'single-panel'
      ? 'single-panel'
      : opts.style === 'six-panel'
        ? 'six-panel'
        : 'four-panel';

  const seq = await paintDiaryComicSequence({
    ...opts,
    layout,
  });
  const first = seq.pages[0];
  return {
    buffer: first.buffer,
    mime: first.mime,
    ext: first.ext,
    style: seq.style,
    title: seq.title,
    panels: first.panelItems.map(formatPanelCaption),
    panelItems: first.panelItems,
    prompt: first.prompt,
    source: first.source,
    usedReference: first.usedReference,
    createdAt: first.createdAt,
  };
}

/** 原子写入单页漫画（兼容旧调用） */
export function saveDiaryComicFile(
  comicsDir: string,
  date: string,
  painted: PaintedDiaryComic,
  previousImageFile?: string | null,
): DiaryComicMeta {
  mkdirSync(comicsDir, { recursive: true });
  const safeDate = date.replace(/[^0-9-]/g, '') || 'diary';
  const fileName = `${safeDate}-${painted.style}-${painted.createdAt}${painted.ext}`;
  const target = join(comicsDir, fileName);
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, painted.buffer);
  renameSync(tmp, target);

  if (previousImageFile && previousImageFile !== fileName) {
    removeDiaryComicFile(comicsDir, previousImageFile);
  }

  const cols: 1 | 2 = painted.style === 'single-panel' ? 1 : 2;
  const rows: 1 | 2 | 3 = painted.style === 'single-panel' ? 1 : painted.style === 'six-panel' ? 3 : 2;
  const pageMeta: DiaryComicPageMeta = {
    imageFile: fileName,
    cols,
    rows,
    panelItems: painted.panelItems,
    prompt: painted.prompt,
    source: painted.source,
    usedReference: painted.usedReference,
    createdAt: painted.createdAt,
  };

  return {
    imageFile: fileName,
    style: painted.style,
    title: painted.title,
    cols,
    rows,
    panels: painted.panels,
    panelItems: painted.panelItems,
    pages: [pageMeta],
    prompt: painted.prompt,
    source: painted.source,
    usedReference: painted.usedReference,
    createdAt: painted.createdAt,
  };
}

/** 原子写入多页（或追加续页）漫画，并在全量重画时自动清理旧文件 */
export function saveDiaryComicSequence(
  comicsDir: string,
  date: string,
  sequence: PaintedDiaryComicSequence,
  opts: {
    existingComic?: DiaryComicMeta | null;
    append?: boolean;
  } = {},
): DiaryComicMeta {
  mkdirSync(comicsDir, { recursive: true });
  const safeDate = date.replace(/[^0-9-]/g, '') || 'diary';

  const priorPages: DiaryComicPageMeta[] = opts.append && opts.existingComic
    ? (opts.existingComic.pages?.length
      ? opts.existingComic.pages
      : [{
        imageFile: opts.existingComic.imageFile,
        cols: opts.existingComic.cols ?? (opts.existingComic.style === 'single-panel' ? 1 : 2),
        rows: (opts.existingComic.rows === 1 || opts.existingComic.rows === 3 ? opts.existingComic.rows : 2) as 1 | 2 | 3,
        panelItems: opts.existingComic.panelItems ?? opts.existingComic.panels.map((text, idx) => ({
          index: idx + 1,
          period: '上午' as TimePeriod,
          text,
        })),
        prompt: opts.existingComic.prompt,
        source: opts.existingComic.source,
        usedReference: opts.existingComic.usedReference,
        createdAt: opts.existingComic.createdAt,
      }])
    : [];

  const writtenPages: DiaryComicPageMeta[] = sequence.pages.map((page, idx) => {
    const pageNo = priorPages.length + idx + 1;
    const fileName = `${safeDate}-${page.pageStyle}-p${pageNo}-${page.createdAt + idx}${page.ext}`;
    const target = join(comicsDir, fileName);
    const tmp = `${target}.tmp`;
    writeFileSync(tmp, page.buffer);
    renameSync(tmp, target);
    return {
      imageFile: fileName,
      cols: page.cols,
      rows: page.rows,
      panelItems: page.panelItems,
      prompt: page.prompt,
      source: page.source,
      usedReference: page.usedReference,
      createdAt: page.createdAt,
    };
  });

  const allPages = [...priorPages, ...writtenPages];

  // 非追加模式下清理旧漫画关联的所有旧文件
  if (!opts.append && opts.existingComic) {
    const oldFiles = new Set<string>();
    if (opts.existingComic.imageFile) oldFiles.add(opts.existingComic.imageFile);
    for (const p of opts.existingComic.pages ?? []) {
      if (p.imageFile) oldFiles.add(p.imageFile);
    }
    const newFiles = new Set(allPages.map((p) => p.imageFile));
    for (const oldFile of oldFiles) {
      if (!newFiles.has(oldFile)) removeDiaryComicFile(comicsDir, oldFile);
    }
  }

  const allPanelItems = allPages.flatMap((p) => p.panelItems);
  const totalRows = allPages.reduce((sum, p) => sum + p.rows, 0);
  const totalPanels = allPanelItems.length;
  const cols: 1 | 2 = allPages.every((p) => p.cols === 1) ? 1 : 2;
  const style: DiaryComicStyle =
    cols === 1 && totalPanels === 1
      ? 'single-panel'
      : totalPanels === 4
        ? 'four-panel'
        : totalPanels === 6
          ? 'six-panel'
          : totalPanels === 8
            ? 'eight-panel'
            : 'multi-page';

  const first = allPages[0];
  return {
    imageFile: first.imageFile,
    style,
    title: opts.append && opts.existingComic?.title ? opts.existingComic.title : sequence.title,
    cols,
    rows: totalRows,
    panels: allPanelItems.map(formatPanelCaption),
    panelItems: allPanelItems,
    pages: allPages,
    prompt: allPages.map((p) => p.prompt).join('\n---\n'),
    source: allPages.some((p) => p.source === 'seedream') ? 'seedream' : 'comic-svg',
    usedReference: allPages.some((p) => p.usedReference),
    createdAt: Date.now(),
  };
}

function resolveSafeComicPath(comicsDir: string, fileName: string): string | null {
  const clean = basename(fileName.trim());
  if (!clean || clean !== fileName.trim() || clean.includes('..')) return null;
  const base = resolve(comicsDir);
  const full = resolve(base, clean);
  if (!full.startsWith(base)) return null;
  return full;
}

export function removeDiaryComicFile(comicsDir: string, fileName: string): void {
  const target = resolveSafeComicPath(comicsDir, fileName);
  if (!target || !existsSync(target)) return;
  try {
    rmSync(target, { force: true });
  } catch {
    // ignore cleanup failures
  }
}

export function readDiaryComicImage(
  comicsDir: string,
  fileName: string,
): { buffer: Buffer; mime: string } | null {
  const target = resolveSafeComicPath(comicsDir, fileName);
  if (!target || !existsSync(target)) return null;
  try {
    if (!statSync(target).isFile()) return null;
    const buffer = readFileSync(target);
    const mime = extToMime(extname(target));
    return { buffer, mime };
  } catch {
    return null;
  }
}

export function readDiaryComicDataUrl(comicsDir: string, fileName: string): string | null {
  const asset = readDiaryComicImage(comicsDir, fileName);
  if (!asset) return null;
  return `data:${asset.mime};base64,${asset.buffer.toString('base64')}`;
}
