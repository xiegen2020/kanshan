import { detectBufferMime, generateSeedreamImage } from '../ai/imageGen.js';
import type { TextGenClient } from '../persona.js';

type CoverRatio = '16:9' | '3:4';

function escapeXml(text: string): string {
  return text
    .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapCoverText(text: string, columns: number, maxLines: number): string[] {
  const chars = Array.from(text.trim().replace(/\s+/g, ' '));
  const lines: string[] = [];
  for (let start = 0; start < chars.length && lines.length < maxLines; start += columns) {
    const end = start + columns;
    const truncated = lines.length === maxLines - 1 && end < chars.length;
    lines.push(truncated
      ? chars.slice(start, end - 1).join('').trimEnd() + '…'
      : chars.slice(start, end).join('').trim());
  }
  return lines;
}

export function renderEditorialCoverSvg(input: { title: string; thesis?: string; ratio: CoverRatio }): string {
  const portrait = input.ratio === '3:4';
  const width = portrait ? 900 : 1200;
  const height = portrait ? 1200 : 675;
  const left = portrait ? 76 : 88;
  const titleSize = portrait ? 78 : 76;
  const titleY = portrait ? 525 : 228;
  const titleLineHeight = portrait ? 98 : 90;
  const titleLines = wrapCoverText(input.title, portrait ? 9 : 10, portrait ? 4 : 3);
  const thesisLines = wrapCoverText(input.thesis ?? '', portrait ? 24 : 26, portrait ? 4 : 2);
  const thesisY = titleY + Math.max(0, titleLines.length - 1) * titleLineHeight + 80;
  const titleText = titleLines.map((line, i) =>
    `<tspan x="${left}" y="${titleY + i * titleLineHeight}">${escapeXml(line)}</tspan>`,
  ).join('');
  const thesisText = thesisLines.map((line, i) =>
    `<tspan x="${left}" y="${thesisY + i * 40}">${escapeXml(line)}</tspan>`,
  ).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="cover-title">
  <title id="cover-title">${escapeXml(input.title)}</title>
  <defs>
    <pattern id="paper-grain" width="19" height="23" patternUnits="userSpaceOnUse">
      <path d="M2 5h2m10 5h1M6 19h2m8 2h1" stroke="#342b23" stroke-opacity=".13"/>
    </pattern>
  </defs>
  <rect width="${width}" height="${height}" fill="#f5eddd"/>
  <rect width="${width}" height="${height}" fill="url(#paper-grain)"/>
  <path d="M${left} 70H${width - left}M${left} ${height - 68}H${width - left}" stroke="#211e1a" stroke-width="2"/>
  <g transform="translate(${portrait ? 690 : 1090} ${portrait ? 260 : 330})">
    <circle r="150" fill="#af3526"/>
    <path d="M-105 106L106-106M-123 80L80-123M-80 123L123-80" stroke="#f5eddd" stroke-width="3"/>
    <circle r="115" fill="none" stroke="#211e1a" stroke-width="2"/>
  </g>
  <rect x="${left}" y="${titleY - titleSize - 44}" width="64" height="8" fill="#af3526"/>
  <text font-family="'Noto Serif CJK SC','Songti SC',SimSun,serif" font-size="${titleSize}" font-weight="700" fill="#211e1a">${titleText}</text>
  <text font-family="'Noto Sans CJK SC','Microsoft YaHei',sans-serif" font-size="28" fill="#443a32">${thesisText}</text>
</svg>`;
}

export async function paintDraftCover(input: {
  title: string;
  thesis?: string;
  ratio?: CoverRatio;
  llm?: TextGenClient | null;
  arkApiKey?: string;
  fetchFn?: typeof fetch;
}): Promise<{
  buffer: Buffer;
  mime: string;
  prompt: string;
  ratio: CoverRatio;
  source: 'seedream' | 'editorial-svg';
}> {
  const ratio = input.ratio ?? '16:9';
  const noText = '画面内不出现文字、字母、数字、标志或水印。';
  const subject = `标题：${input.title}${input.thesis?.trim() ? `\n观点：${input.thesis}` : ''}`;
  let prompt = `以以下主题为灵感，创作克制的编辑插画。用单一主体、清晰的视觉隐喻、大面积留白和高对比纸张肌理，配色限于暖白、墨黑与一处朱红。\n${subject}\n${noText}`;
  if (input.llm) {
    try {
      const generated = await input.llm.complete({
        system: `把标题和观点压缩成一段克制的中文编辑插画提示词。提炼具体的视觉隐喻，保留留白和纸感。${noText}只输出提示词。`,
        prompt: subject,
        temperature: 0.3,
        maxTokens: 240,
      });
      const description = generated.trim().replace(/\s+/g, ' ');
      if (description) prompt = `${description}\n${noText}`;
    } catch {
      // 文案生成不可用时沿用本地提示词。
    }
  }

  if (input.arkApiKey?.trim()) {
    try {
      const sizes = ratio === '16:9' ? ['1920x1080', '1600x900', '2K'] : ['1440x1920', '1024x1365', '2K'];
      const image = await generateSeedreamImage({ arkApiKey: input.arkApiKey, prompt, sizes, fetchFn: input.fetchFn });
      if (image?.b64) {
        const buffer = Buffer.from(image.b64, 'base64');
        if (buffer.length) return { buffer, mime: image.mime, prompt, ratio, source: 'seedream' };
      }
      if (image?.url) {
        const fetchFn = input.fetchFn ?? globalThis.fetch;
        const response = await fetchFn(image.url);
        if (response.ok) {
          const buffer = Buffer.from(await response.arrayBuffer());
          if (buffer.length) {
            return { buffer, mime: detectBufferMime(buffer), prompt, ratio, source: 'seedream' };
          }
        }
      }
    } catch {
      // 生图或下载失败时使用本地封面。
    }
  }

  return {
    buffer: Buffer.from(renderEditorialCoverSvg({ title: input.title, thesis: input.thesis, ratio })),
    mime: 'image/svg+xml',
    prompt,
    ratio,
    source: 'editorial-svg',
  };
}
