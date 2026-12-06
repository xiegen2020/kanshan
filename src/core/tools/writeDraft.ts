import type { ArkClient } from '../net/ark.js';

/** 03 文档的禁用词与 AI 味句式 */
export const BANNED = [
  '首先',
  '其次',
  '综上所述',
  '值得注意的是',
  '赋能',
  '闭环',
  '底层逻辑',
  '不仅',
  '随着',
  '在当今社会',
];

export function findViolations(text: string): string[] {
  return BANNED.filter((w) => text.includes(w));
}

export interface DraftResult {
  markdown: string;
  violations: string[];
}

export interface DraftInput {
  title?: string;
  outline: string[];
  styleCard?: string;
  materials?: string;
}

const HARD_RULES = `写作约束：
- 不得新增素材之外的事实、数字、人名、案例
- 每个事实句后标 [cXX]
- 不用"首先/其次/综上所述/值得注意的是/赋能/闭环/底层逻辑"
- 不用"不仅…而且""随着…的发展""在当今社会"
- 口语，短句`;

export async function writeDraft(ark: ArkClient, input: DraftInput): Promise<DraftResult> {
  if (!input.outline.length) throw new Error('outline is empty');

  const sections: string[] = [];
  for (const title of input.outline) {
    const { content } = await ark.chat({
      messages: [
        { role: 'system', content: HARD_RULES },
        {
          role: 'user',
          content: `素材：${input.materials ?? '（无）'}\n风格：${input.styleCard ?? '（无）'}\n只写这一节：${title}\n只输出正文，不要标题。`,
        },
      ],
    });
    sections.push(`## ${title}\n\n${content.trim()}`);
  }

  const heading = input.title?.trim() || '草稿';
  const markdown = `# ${heading}\n\n${sections.join('\n\n')}\n`;
  return { markdown, violations: findViolations(markdown) };
}
