export const DEFAULT_SEEDREAM_MODELS = [
  'doubao-seedream-4-0-20260415',
  'doubao-seedream-5-0-flash-260915',
] as const;

export const SEEDREAM_ENDPOINT = 'https://ark.cn-beijing.volces.com/api/v3/images/generations';

/** 不同漫画版式的推荐高清尺寸降级链：2×2 为 3:4 竖版，2×3 为 2:3 竖版，单格为 4:3 横版 */
export const COMIC_SIZES = {
  'four-panel': ['1728x2304', '1440x1920', '1024x1365', '2K'] as const,
  'six-panel': ['1536x2304', '1664x2496', '1344x2016', '2K'] as const,
  'single-panel': ['2304x1728', '1920x1440', '1365x1024', '2K'] as const,
} as const;

export type SupportedImageMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

interface WinningCombo {
  useRef: boolean;
  model: string;
  size: string;
}

/** 进程内记住首次跑通的 (useRef, model, size)，避免后续每次生成重复试错 */
const winningComboCache = new Map<string, WinningCombo>();

/** 根据 base64 魔术字节识别真实图片 MIME（无法识别时回退 PNG，兼容单测假数据） */
export function detectImageMime(b64: string): SupportedImageMime {
  const head = b64.trim().slice(0, 16);
  if (head.startsWith('/9j/')) return 'image/jpeg';
  if (head.startsWith('iVBORw0KGgo')) return 'image/png';
  if (head.startsWith('UklGR')) return 'image/webp';
  if (head.startsWith('R0lGOD')) return 'image/gif';
  return 'image/png';
}

export function detectBufferMime(buf: Buffer): SupportedImageMime {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (buf.length >= 6 && buf.subarray(0, 6).toString('ascii').startsWith('GIF8')) return 'image/gif';
  return 'image/png';
}

export function mimeToExt(mime: string): '.jpg' | '.png' | '.webp' | '.gif' | '.svg' {
  switch (mime.toLowerCase()) {
    case 'image/jpeg':
      return '.jpg';
    case 'image/webp':
      return '.webp';
    case 'image/gif':
      return '.gif';
    case 'image/svg+xml':
      return '.svg';
    default:
      return '.png';
  }
}

export function extToMime(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    default:
      return 'application/octet-stream';
  }
}

export interface SeedreamGenResult {
  b64?: string;
  url?: string;
  mime: SupportedImageMime;
  model: string;
  usedReference: boolean;
}

export async function generateSeedreamImage(opts: {
  arkApiKey?: string;
  prompt: string;
  imageModel?: string;
  sizes?: readonly string[];
  referenceImageDataUrl?: string;
  referencePromptPrefix?: string;
  fetchFn?: typeof fetch;
}): Promise<SeedreamGenResult | null> {
  const apiKey = opts.arkApiKey?.trim();
  if (!apiKey) return null;

  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const useCache = !opts.fetchFn;
  const models = opts.imageModel?.trim() ? [opts.imageModel.trim()] : [...DEFAULT_SEEDREAM_MODELS];
  const sizes = opts.sizes?.length ? [...opts.sizes] : ['1024x1024', '2K'];
  const refVariants = opts.referenceImageDataUrl ? [true, false] : [false];

  const cacheKey = `${models.join(',')}|${sizes.join(',')}|${Boolean(opts.referenceImageDataUrl)}`;
  const candidates: WinningCombo[] = [];
  const cached = useCache ? winningComboCache.get(cacheKey) : undefined;
  if (cached) candidates.push(cached);
  for (const useRef of refVariants) {
    for (const model of models) {
      for (const size of sizes) {
        if (cached && cached.useRef === useRef && cached.model === model && cached.size === size) continue;
        candidates.push({ useRef, model, size });
      }
    }
  }

  for (const { useRef, model, size } of candidates) {
    const finalPrompt = useRef && opts.referencePromptPrefix
      ? `${opts.referencePromptPrefix}${opts.prompt}`
      : opts.prompt;

    try {
      const payload: Record<string, unknown> = {
        model,
        prompt: finalPrompt,
        size,
        response_format: 'b64_json',
        watermark: false,
      };
      if (useRef && opts.referenceImageDataUrl) {
        payload.image = opts.referenceImageDataUrl;
      }
      const res = await fetchFn(SEEDREAM_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
      const b64 = json.data?.[0]?.b64_json;
      const url = json.data?.[0]?.url;
      if (b64) {
        if (useCache) winningComboCache.set(cacheKey, { useRef, model, size });
        return {
          b64,
          mime: detectImageMime(b64),
          model,
          usedReference: useRef,
        };
      }
      if (url) {
        if (useCache) winningComboCache.set(cacheKey, { useRef, model, size });
        return {
          url,
          mime: 'image/png',
          model,
          usedReference: useRef,
        };
      }
    } catch {
      // 尝试下一个尺寸/模型，或退回无参考图纯文生图
    }
  }

  return null;
}
