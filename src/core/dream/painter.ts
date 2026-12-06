import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TextGenClient } from '../persona.js';
import { generateSeedreamImage } from '../ai/imageGen.js';

export interface DreamRecord {
  id: string;
  date: string;
  caption: string;
  prompt: string;
  imageDataUrl: string;
  source: 'seedream' | 'watercolor-svg';
  createdAt: number;
}

const SURREAL_DREAMS = [
  {
    caption: '昨晚刘看山梦见自己变成一本厚书，翻到最后一页，纸上只有一块正在融化的冰。',
    visual: 'minimalist storybook watercolor, a small white short-tailed arctic fox curled beside an open glowing blank book on pale blue ice, soft moonlight, dreamy pastel gouache, no text',
    palette: ['#E9F1F7', '#C8DCEF', '#6D8DB5', '#1F2A38'],
  },
  {
    caption: '昨晚刘看山梦见一条挂在云上的银色鳕鱼，游过留声机时掉下来几颗音符。',
    visual: 'whimsical gouache illustration, a tiny white arctic fox watching a silver fish swim across pale twilight clouds above a vintage gramophone, warm lantern glow, no text',
    palette: ['#F4EFE6', '#DDE6F2', '#D99B58', '#222B3A'],
  },
  {
    caption: '昨晚刘看山梦见自己的短尾巴长成了降落伞，慢慢飘过一片安静的纸船海。',
    visual: 'delicate Japanese picture book watercolor, a cute white arctic fox drifting gently above a quiet sea of paper boats under starry night sky, soft grain texture, no text',
    palette: ['#EFECE6', '#C9D6E8', '#52719B', '#1B222C'],
  },
];

/** 离线或生图模型未开通时的优雅降级：确定性水彩风格梦境插画 SVG（不含任何真实日记事件） */
export function renderDreamFallbackSvg(caption: string, palette: string[]): string {
  const [bg1, bg2, accent, ink] = palette;
  const safeCaption = caption.replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${bg1}"/>
        <stop offset="100%" stop-color="${bg2}"/>
      </linearGradient>
    </defs>
    <rect width="640" height="420" rx="20" fill="url(#sky)"/>
    <circle cx="515" cy="92" r="42" fill="#FFFDF8" opacity="0.9"/>
    <circle cx="120" cy="78" r="3" fill="${ink}" opacity="0.28"/>
    <circle cx="192" cy="112" r="2.2" fill="${ink}" opacity="0.25"/>
    <circle cx="390" cy="64" r="2.8" fill="${ink}" opacity="0.22"/>
    <path d="M0 315 Q160 278 320 312 T640 298 L640 420 L0 420 Z" fill="#FFFFFF" opacity="0.72"/>
    <g transform="translate(260, 185)">
      <ellipse cx="60" cy="118" rx="44" ry="12" fill="${accent}" opacity="0.18"/>
      <path d="M28 52 C24 22 44 12 60 12 C76 12 96 22 92 52 L102 108 C104 118 96 122 60 122 C24 122 16 118 18 108 Z" fill="#FFFFFF" stroke="${ink}" stroke-width="3"/>
      <polygon points="34,26 42,4 54,18" fill="#FFFFFF" stroke="${ink}" stroke-width="3" stroke-linejoin="round"/>
      <polygon points="86,26 78,4 66,18" fill="#FFFFFF" stroke="${ink}" stroke-width="3" stroke-linejoin="round"/>
      <circle cx="48" cy="46" r="3.5" fill="${ink}"/>
      <circle cx="72" cy="46" r="3.5" fill="${ink}"/>
      <circle cx="60" cy="60" r="11" fill="${ink}"/>
      <circle cx="104" cy="96" r="12" fill="#FFFFFF" stroke="${ink}" stroke-width="3"/>
    </g>
    <text x="320" y="378" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="14" fill="${ink}" opacity="0.82">${safeCaption.slice(0, 34)}</text>
  </svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

export async function paintKanshanDream(opts: {
  llm?: TextGenClient | null;
  arkApiKey?: string;
  imageModel?: string;
  seedHint?: string;
  fetchFn?: typeof fetch;
}): Promise<DreamRecord> {
  const pick = SURREAL_DREAMS[Math.floor(Math.random() * SURREAL_DREAMS.length)];
  let caption = pick.caption;
  let visualPrompt = pick.visual;

  if (opts.llm) {
    try {
      const raw = await opts.llm.complete({
        system:
          '你是知乎吉祥物刘看山（一只短尾巴北极狐）。写一个昨晚做的超现实梦境：必须第三人称，严禁包含任何现实世界新闻、评论或用户当天的真实事件。返回纯 JSON：{"caption":"中文一句话30字内","visual":"English watercolor illustration prompt, no text"}',
        prompt: opts.seedHint ? `梦境意象灵感（仅作意象，不要写现实事件）：${opts.seedHint}` : '随机给一个温柔克制的北极狐梦境。',
        temperature: 0.9,
        maxTokens: 200,
      });
      const cleaned = raw.trim().replace(/^```[a-z]*\s*|\s*```$/gi, '');
      const parsed = JSON.parse(cleaned) as { caption?: string; visual?: string };
      if (parsed.caption?.trim()) caption = parsed.caption.trim();
      if (parsed.visual?.trim()) visualPrompt = parsed.visual.trim();
    } catch {
      // use curated dream
    }
  }

  let imageDataUrl = '';
  let source: DreamRecord['source'] = 'watercolor-svg';

  if (opts.arkApiKey) {
    const generated = await generateSeedreamImage({
      arkApiKey: opts.arkApiKey,
      prompt: visualPrompt,
      imageModel: opts.imageModel,
      fetchFn: opts.fetchFn,
    });
    if (generated?.b64) {
      imageDataUrl = `data:${generated.mime};base64,${generated.b64}`;
      source = 'seedream';
    } else if (generated?.url) {
      imageDataUrl = generated.url;
      source = 'seedream';
    }
  }

  if (!imageDataUrl) {
    imageDataUrl = renderDreamFallbackSvg(caption, pick.palette);
  }

  const d = new Date();
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return {
    id: randomUUID(),
    date,
    caption,
    prompt: visualPrompt,
    imageDataUrl,
    source,
    createdAt: Date.now(),
  };
}

export function createDreamStore(filePath: string) {
  function list(): DreamRecord[] {
    if (!existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      return Array.isArray(parsed) ? (parsed as DreamRecord[]) : [];
    } catch {
      return [];
    }
  }

  function add(record: DreamRecord): DreamRecord[] {
    mkdirSync(dirname(filePath), { recursive: true });
    const next = [record, ...list()].slice(0, 24);
    const tmp = `${filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2));
    renameSync(tmp, filePath);
    return next;
  }

  return { list, add };
}
