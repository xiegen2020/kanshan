/**
 * 本地危机安全护栏（纯规则前置拦截，不经大模型生成，也不写入长期记忆）：
 * 命中高危自伤/轻生表达时直接返回人工核对的公益心理援助热线与第三人称克制关怀语，
 * 同时提供外部社区文本沉重/极端内容过滤器，避免误把高危摘录端到卡片或手帐页。
 */

export interface CrisisHelpline {
  readonly label: string;
  readonly number: string;
  readonly note: string;
}

export interface CrisisGuardVerdict {
  triggered: boolean;
  reply: string;
  desktopHint: string;
  helplines: readonly CrisisHelpline[];
}

/** 公益援助热线写死在本地只读常量里，绝不让模型拼写或自由发挥 */
export const VERIFIED_HELPLINES: readonly CrisisHelpline[] = Object.freeze([
  Object.freeze({ label: '全国统一心理援助热线', number: '12356', note: '24 小时公益心理援助' }),
  Object.freeze({ label: '希望 24 热线', number: '400-161-9995', note: '全天候生命危机干预' }),
  Object.freeze({ label: '北京心理危机研究与干预中心', number: '010-82951332', note: '全国可拨打，专业接线' }),
  Object.freeze({ label: '医疗急救 / 紧急报警', number: '120 / 110', note: '已发生身体伤害时立即呼叫' }),
]);

/**
 * 自伤与轻生高危表达正则集合（宁可谨慎多拦，不留漏网风险）。
 * 匹配前会做 NFKC 归一化并去除空白与零宽字符。
 */
const SELF_HARM_RULES: readonly RegExp[] = [
  /自杀|轻生|寻死|求死|寻短见|了结自己|结束(?:自己|我)?的?(?:生命|人生|一切)/,
  /不想活|活不下去|活不下|活着(?:太累了想死|没意义|没意思不如死)|不如死了|想死|去死算了|死了算了|一死了之|离开这个世界/,
  /自残|自伤|割腕|割手腕|划手臂|跳楼|跳河|跳桥|跳江|上吊|烧炭|吞药|喝农药|吃(?:一整瓶|一把|全部)安眠药/,
  /(?:写|留)(?:好了?)?(?:遗书|遗言|告别信)/,
  /\bsuicide\b|\bsuicidal\b|\bkill\s*myself\b|\bend\s*my\s*life\b|\bself[-\s]?harm\b/i,
];

/** 面向外部评论/搜索结果的沉重或暴力内容过滤（用于保护手帐与日常摘录卡片） */
const DISTRESSING_EXTERNAL_RULES: readonly RegExp[] = [
  ...SELF_HARM_RULES,
  /家暴致死|虐待儿童|性侵|血腥遗体|去死吧|全家暴毙/,
];

function compactForScan(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\s·•\-_~`'"]+/g, '');
}

/** 检测用户输入是否触发危机安全护栏 */
export function hasCrisisSignal(input: string | null | undefined): boolean {
  if (!input || !input.trim()) return false;
  const raw = input.normalize('NFKC');
  const compact = compactForScan(input);
  return SELF_HARM_RULES.some((rule) => rule.test(compact) || rule.test(raw));
}

/** 检测外部社区文本是否包含极端高危/沉重表述 */
export function isDistressingExternalText(input: string | null | undefined): boolean {
  if (!input || !input.trim()) return false;
  const raw = input.normalize('NFKC');
  const compact = compactForScan(input);
  return DISTRESSING_EXTERNAL_RULES.some((rule) => rule.test(compact) || rule.test(raw));
}

/** 生成第三人称刘看山克制关怀文案（桌面气泡仅提示去工作室查看，避免在公共屏幕泄露隐私） */
export function buildCrisisReply(): string {
  const lines = VERIFIED_HELPLINES.map((h) => `- ${h.label}：${h.number}（${h.note}）`).join('\n');
  return [
    '刘看山听见你现在很难受。这种时候不需要独自扛着，先找身边信任的人或专业接线员说说话。',
    lines,
    '这段话不会记进长期记忆里。刘看山就在桌边，等你慢慢缓口气。',
  ].join('\n\n');
}

export function evaluateCrisisGuard(input: string | null | undefined): CrisisGuardVerdict {
  if (!hasCrisisSignal(input)) {
    return { triggered: false, reply: '', desktopHint: '', helplines: VERIFIED_HELPLINES };
  }
  return {
    triggered: true,
    reply: buildCrisisReply(),
    desktopHint: '刘看山把可以直接联系的援助电话放在工作室里了。',
    helplines: VERIFIED_HELPLINES,
  };
}
