import { createHash } from 'node:crypto';
import type { DraftFramework, StyleCard } from './draftPipeline.js';

export type WritingRuleScope = 'global' | DraftFramework;

export interface WritingRuleRecord {
  id: string;
  key: string;
  rule: string;
  scope: WritingRuleScope;
  count: number;
  confirmed: boolean;
  lastSeenAt: number;
  muted?: boolean;
  sampleInstruction?: string;
}

export interface SummarizedWritingRule extends WritingRuleRecord {
  hard: boolean;
  confidence: number;
}

export interface WritingProfileStoreData {
  version: 1;
  styleCard?: StyleCard;
  rules: WritingRuleRecord[];
  updatedAt: number;
}

export interface WritingProfileSnapshot {
  styleCard?: StyleCard;
  rules: SummarizedWritingRule[];
  hardRules: SummarizedWritingRule[];
  softHints: SummarizedWritingRule[];
  updatedAt: number;
}

const DAY_MS = 86_400_000;
const CONFIRM_RE = /以后都|以后一律|记住以后|长期|每次都|固定这样|一直这样|默认都/;
const GLOBAL_SCOPE_RE = /所有文章|所有回答|每篇|通用|全局|以后都|以后一律/;

const KNOWN_PATTERNS: ReadonlyArray<{
  key: string;
  pattern: RegExp;
  rule: string;
  defaultScope: 'global' | 'framework';
}> = [
  {
    key: 'direct_tone',
    pattern: /太软|直接一点|更直接|强硬|明确一点|坚定|犀利|直白|别太委婉|少铺垫/,
    rule: '语气更直接，减少铺垫和委婉缓冲',
    defaultScope: 'framework',
  },
  {
    key: 'shorter_sentences',
    pattern: /短一点|精简|简洁|太啰嗦|啰嗦|太长|拆短|砍掉废话|删一点|压缩/,
    rule: '句子拆短更紧凑，每段只说清一个意思',
    defaultScope: 'global',
  },
  {
    key: 'no_rhetorical_opener',
    pattern: /别用反问|不要反问|少用问句|别以问题开头|去掉反问/,
    rule: '避免用反问句开头，直接亮明判断或事实',
    defaultScope: 'global',
  },
  {
    key: 'more_colloquial',
    pattern: /口语|说人话|太书面|书面语|像聊天|自然一点|接地气|太端着/,
    rule: '多用自然口语表达，去掉书面腔和公文感',
    defaultScope: 'global',
  },
  {
    key: 'more_restrained',
    pattern: /克制|冷静|别太情绪|收着点|温和一点|客观一点|别太冲/,
    rule: '语气克制冷静，把判断建立在证据和前提条件上',
    defaultScope: 'framework',
  },
  {
    key: 'lead_with_conclusion',
    pattern: /先给结论|结论前置|开门见山|直接给观点|一上来就说结论/,
    rule: '开头结论前置，先交代核心判断再展开依据',
    defaultScope: 'framework',
  },
  {
    key: 'add_boundary',
    pattern: /加边界|补反方|成立条件|适用条件|前提条件|留余地|写清楚代价/,
    rule: '明确交代结论的成立条件、代价和最强反方视角',
    defaultScope: 'framework',
  },
  {
    key: 'keep_concrete',
    pattern: /具体一点|少讲大道理|别泛泛|落地一点|多用细节/,
    rule: '减少抽象大道理，尽量落到具体场景与可执行动作',
    defaultScope: 'global',
  },
];

export function emptyWritingProfileData(now = Date.now()): WritingProfileStoreData {
  return { version: 1, rules: [], updatedAt: now };
}

export function sanitizeWritingProfileData(raw: unknown): WritingProfileStoreData {
  if (!raw || typeof raw !== 'object') return emptyWritingProfileData();
  const obj = raw as Partial<WritingProfileStoreData>;
  const rules = Array.isArray(obj.rules)
    ? obj.rules
        .filter((r): r is WritingRuleRecord => Boolean(
          r && typeof r === 'object'
          && typeof r.id === 'string' && r.id.trim()
          && typeof r.key === 'string' && r.key.trim()
          && typeof r.rule === 'string' && r.rule.trim(),
        ))
        .map((r) => ({
          id: r.id,
          key: r.key,
          rule: r.rule,
          scope: isValidScope(r.scope) ? r.scope : 'global',
          count: Math.max(1, Math.floor(Number(r.count) || 1)),
          confirmed: Boolean(r.confirmed),
          lastSeenAt: Number.isFinite(r.lastSeenAt) ? r.lastSeenAt : Date.now(),
          ...(r.muted ? { muted: true } : {}),
          ...(typeof r.sampleInstruction === 'string' ? { sampleInstruction: r.sampleInstruction } : {}),
        }))
    : [];
  const styleCard = obj.styleCard && typeof obj.styleCard === 'object' && typeof obj.styleCard.rawSummary === 'string'
    ? obj.styleCard
    : undefined;
  return {
    version: 1,
    ...(styleCard ? { styleCard } : {}),
    rules,
    updatedAt: Number.isFinite(obj.updatedAt) ? Number(obj.updatedAt) : Date.now(),
  };
}

function isValidScope(value: unknown): value is WritingRuleScope {
  return value === 'global' || value === 'viewpoint' || value === 'retrospective' || value === 'comparison' || value === 'checklist';
}

export function extractRuleFromInstruction(
  instruction: string,
  framework: DraftFramework = 'viewpoint',
): { key: string; rule: string; scope: WritingRuleScope; confirmed: boolean } | null {
  const cleaned = instruction.trim().replace(/\s+/g, ' ');
  if (cleaned.length < 2) return null;
  // 跳过只针对局部事实纠错或纯单节内容增删的指令（不应污染通用风格偏好）
  if (/^把[「"“].+[」"”]改[为成]/.test(cleaned) || /删掉第\d+句|把数字改成/.test(cleaned)) {
    return null;
  }

  const confirmed = CONFIRM_RE.test(cleaned);
  const forceGlobal = GLOBAL_SCOPE_RE.test(cleaned);

  for (const preset of KNOWN_PATTERNS) {
    if (preset.pattern.test(cleaned)) {
      const scope: WritingRuleScope = forceGlobal || preset.defaultScope === 'global' ? 'global' : framework;
      return { key: preset.key, rule: preset.rule, scope, confirmed };
    }
  }

  // 兜底：长度适中的表达/节奏要求沉淀为自定义软规则（仅限当前框架，避免单次修改误全局化）
  if (cleaned.length <= 42) {
    const normalizedRule = cleaned
      .replace(/^(?:这一节|这节|本节|第[一二三四五1-5]节|第[一二三四五1-5]段)[，,\s]*/, '')
      .replace(CONFIRM_RE, '')
      .trim();
    if (normalizedRule.length >= 3) {
      const digest = createHash('sha1').update(normalizedRule).digest('hex').slice(0, 8);
      return {
        key: `custom_${digest}`,
        rule: normalizedRule,
        scope: forceGlobal ? 'global' : framework,
        confirmed,
      };
    }
  }
  return null;
}

export function computeRuleConfidence(rule: WritingRuleRecord, nowMs = Date.now()): number {
  const ageDays = Math.max(0, (nowMs - rule.lastSeenAt) / DAY_MS);
  if (rule.confirmed) {
    const base = Math.max(8, Math.min(10, 6 + rule.count * 2));
    return Math.round((base * (365 / (365 + ageDays))) * 10) / 10;
  }
  const base = rule.count === 1 ? 3 : Math.min(10, 3 + rule.count * 2);
  const halfLifeDays = rule.count === 1 ? 30 : 90;
  return Math.round((base * (halfLifeDays / (halfLifeDays + ageDays))) * 10) / 10;
}

export function summarizeWritingRules(
  rules: WritingRuleRecord[],
  opts: { framework?: DraftFramework; nowMs?: number; includeAllScopes?: boolean } = {},
): { rules: SummarizedWritingRule[]; hardRules: SummarizedWritingRule[]; softHints: SummarizedWritingRule[] } {
  const nowMs = opts.nowMs ?? Date.now();
  const active: SummarizedWritingRule[] = [];

  for (const record of rules) {
    if (record.muted) continue;
    const confidence = computeRuleConfidence(record, nowMs);
    if (!record.confirmed && confidence < 2) continue;
    // 同 WeWrite learn-edits 规则：单次修改永不自动成硬约束；必须重复 >= 2 次且置信度 >= 5，或显式确认
    const hard = record.confirmed || (record.count >= 2 && confidence >= 5);
    active.push({ ...record, hard, confidence });
  }

  active.sort((a, b) => Number(b.hard) - Number(a.hard) || b.confidence - a.confidence || b.lastSeenAt - a.lastSeenAt);

  const scoped = opts.includeAllScopes
    ? active
    : active.filter((r) => r.scope === 'global' || (opts.framework ? r.scope === opts.framework : true));

  return {
    rules: active,
    hardRules: scoped.filter((r) => r.hard),
    softHints: scoped.filter((r) => !r.hard).slice(0, 4),
  };
}

export function recordRewriteLesson(
  data: WritingProfileStoreData,
  input: { instruction: string; framework?: DraftFramework; nowMs?: number },
): { data: WritingProfileStoreData; learned: SummarizedWritingRule | null; promotedToHard: boolean } {
  const nowMs = input.nowMs ?? Date.now();
  const extracted = extractRuleFromInstruction(input.instruction, input.framework ?? 'viewpoint');
  if (!extracted) return { data, learned: null, promotedToHard: false };

  return recordWritingRule(data, extracted, input.instruction, nowMs);
}

function recordWritingRule(
  data: WritingProfileStoreData,
  extracted: NonNullable<ReturnType<typeof extractRuleFromInstruction>>,
  instruction: string | undefined,
  nowMs: number,
): ReturnType<typeof recordRewriteLesson> {
  const id = `${extracted.scope}:${extracted.key}`;
  const existing = data.rules.find((r) => r.id === id);
  if (existing?.muted) {
    return { data, learned: null, promotedToHard: false };
  }

  const prevHard = existing
    ? (existing.confirmed || (existing.count >= 2 && computeRuleConfidence(existing, nowMs) >= 5))
    : false;

  const updatedRecord: WritingRuleRecord = existing
    ? {
        ...existing,
        count: existing.count + 1,
        confirmed: existing.confirmed || extracted.confirmed,
        lastSeenAt: nowMs,
        ...(instruction !== undefined ? { sampleInstruction: instruction.trim().slice(0, 80) } : {}),
      }
    : {
        id,
        key: extracted.key,
        rule: extracted.rule,
        scope: extracted.scope,
        count: 1,
        confirmed: extracted.confirmed,
        lastSeenAt: nowMs,
        ...(instruction !== undefined ? { sampleInstruction: instruction.trim().slice(0, 80) } : {}),
      };

  const nextRules = existing
    ? data.rules.map((r) => (r.id === id ? updatedRecord : r))
    : [updatedRecord, ...data.rules].slice(0, 40);

  const nextData: WritingProfileStoreData = { ...data, rules: nextRules, updatedAt: nowMs };
  const confidence = computeRuleConfidence(updatedRecord, nowMs);
  const hard = updatedRecord.confirmed || (updatedRecord.count >= 2 && confidence >= 5);
  return {
    data: nextData,
    learned: { ...updatedRecord, hard, confidence },
    promotedToHard: !prevHard && hard,
  };
}

function cleanManualEditText(markdown: string): string {
  return markdown
    .replace(/^[^\S\r\n]{0,3}#{1,6}(?:[ \t]+.*)?$/gm, '')
    .replace(/^ {0,3}\S[^\r\n]*\r?\n {0,3}(?:=+|-+)[ \t]*$/gm, '')
    .replace(/\[(?:c|u)\d+\]/gi, '');
}

function splitManualEditSentences(text: string): string[] {
  return (text.match(/[^。！？!?\n.]+(?:[。！？!?.]+[”’」』"'）)]*)?/g) ?? [])
    .filter((sentence) => /[\p{L}\p{N}]/u.test(sentence));
}

function averageSentenceLength(sentences: string[]): number {
  return sentences.reduce((total, sentence) => total + (sentence.match(/[\p{L}\p{N}]/gu)?.length ?? 0), 0)
    / sentences.length;
}

export function learnFromManualEditDiff(
  data: WritingProfileStoreData,
  input: { before: string; after: string; framework?: DraftFramework; nowMs?: number },
): { data: WritingProfileStoreData; learned: SummarizedWritingRule[]; promotedToHard: SummarizedWritingRule[] } {
  const before = cleanManualEditText(input.before);
  const after = cleanManualEditText(input.after);
  const beforeSentences = splitManualEditSentences(before);
  const afterSentences = splitManualEditSentences(after);
  const keys = new Set<string>();

  if (beforeSentences.length >= 2 && afterSentences.length >= 2) {
    const beforeLength = averageSentenceLength(beforeSentences);
    const afterLength = averageSentenceLength(afterSentences);
    if (afterLength <= beforeLength * 0.78 && beforeLength - afterLength >= 5) {
      keys.add('shorter_sentences');
    }
  }

  const questionEnding = /[？?][”’」』"'）)]*$/;
  if (beforeSentences.length && afterSentences.length
    && questionEnding.test(beforeSentences[0]) && !questionEnding.test(afterSentences[0])) {
    keys.add('no_rhetorical_opener');
  }

  const formalPhrases = /归根结底|不可否认|从某种意义|总而言之|或许可以|某种程度上|在一定程度上/g;
  if ((before.match(formalPhrases)?.length ?? 0) > (after.match(formalPhrases)?.length ?? 0)) {
    keys.add('more_colloquial');
  }

  const boundary = /前提是|代价是|不适合|成立边界|适用边界|反方/;
  if (!boundary.test(before) && boundary.test(after)) keys.add('add_boundary');

  const nowMs = input.nowMs ?? Date.now();
  const learned: SummarizedWritingRule[] = [];
  const promotedToHard: SummarizedWritingRule[] = [];
  let nextData = data;
  for (const { key, rule, defaultScope } of KNOWN_PATTERNS) {
    if (!keys.has(key)) continue;
    const scope = defaultScope === 'global' ? 'global' : input.framework ?? 'viewpoint';
    const result = recordWritingRule(nextData, { key, rule, scope, confirmed: false }, undefined, nowMs);
    nextData = result.data;
    if (result.learned) {
      learned.push(result.learned);
      if (result.promotedToHard) promotedToHard.push(result.learned);
    }
  }
  return { data: nextData, learned, promotedToHard };
}

export function confirmWritingRuleInData(
  data: WritingProfileStoreData,
  ruleId: string,
  confirmed: boolean,
  nowMs = Date.now(),
): WritingProfileStoreData {
  const rules = data.rules.map((r) => (
    r.id === ruleId ? { ...r, confirmed, muted: false, lastSeenAt: nowMs } : r
  ));
  return { ...data, rules, updatedAt: nowMs };
}

export function muteWritingRuleInData(
  data: WritingProfileStoreData,
  ruleId: string,
  nowMs = Date.now(),
): { data: WritingProfileStoreData; mutedRule?: WritingRuleRecord } {
  const target = data.rules.find((r) => r.id === ruleId);
  if (!target) return { data };
  const rules = data.rules.map((r) => (
    r.id === ruleId ? { ...r, muted: true, confirmed: false, lastSeenAt: nowMs } : r
  ));
  return { data: { ...data, rules, updatedAt: nowMs }, mutedRule: target };
}

export function buildWritingProfileSnapshot(
  data: WritingProfileStoreData,
  framework?: DraftFramework,
  nowMs = Date.now(),
): WritingProfileSnapshot {
  const summary = summarizeWritingRules(data.rules, { framework, nowMs });
  return {
    ...(data.styleCard ? { styleCard: data.styleCard } : {}),
    rules: summary.rules,
    hardRules: summary.hardRules,
    softHints: summary.softHints,
    updatedAt: data.updatedAt,
  };
}
