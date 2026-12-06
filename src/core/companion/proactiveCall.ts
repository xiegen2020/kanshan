/**
 * 主动实时语音来电状态机与上下文构建器（纯函数，无 IO）：
 * - 绝不静默偷开麦克风：先发来电邀约卡片（kind: 'call-invite'），用户显式点击「接听」才建连开麦；
 * - 接听后把本次关怀上下文 + 长期核心记忆 + 禁忌边界 + 近期对话注入实时语音 session，并触发刘看山先轻声开口；
 * - 严格遵守刘看山第三人称克制口吻（不用「我」、无卖萌语气词、绝不暴露持仓资金额、严禁荐股）。
 */

import type { PetBubbleDTO, ProactiveCallScene } from '../../shared/apiTypes.js';
import type { DialogueTurn } from '../turn.js';
import {
  DISMISS_BACKOFF_THRESHOLD,
  isQuietHour,
  markNudgeDispatched,
  type CompanionLedger,
  type CompanionSettings,
} from './rhythm.js';

export type { ProactiveCallScene };

export interface VoiceCallBrief {
  id: string;
  scene: ProactiveCallScene;
  title: string;
  summary: string;
  /** 注入实时语音 session.instructions 的本次来电背景 */
  contextPrompt: string;
  /** 建连成功后触发刘看山先开口的内部提示（短指令） */
  openingPrompt: string;
  /** 无语音凭证或改转文字聊时的开场输入 */
  fallbackChatText: string;
  memoryId?: number;
  createdAt: number;
}

export type ProactiveCallBlockReason =
  | 'call-disabled'
  | 'voice-unconfigured'
  | 'voice-active'
  | 'focus-quiet'
  | 'quiet-hours'
  | 'backed-off'
  | 'call-cap'
  | 'ui-busy'
  | 'call-spacing';

export interface ProactiveCallGateContext {
  nowMs: number;
  settings: CompanionSettings;
  ledger: CompanionLedger;
  voiceReady: boolean;
  voiceActive: boolean;
  focusQuiet: boolean;
  uiBusy: boolean;
  /** 深夜主动关怀允许跨越夜间免打扰窗（但仍受总开关/专注/退避/每日上限约束） */
  allowQuietHours?: boolean;
}

export type ProactiveCallGateVerdict =
  | { allow: true }
  | { allow: false; reason: ProactiveCallBlockReason };

export const CALL_MIN_SPACING_MS = 3 * 3600_000;
export const CALL_INVITE_TTL_MS = 30_000;

/** 评估此刻是否适合发起一次主动实时语音来电邀约 */
export function evaluateProactiveCallGate(ctx: ProactiveCallGateContext): ProactiveCallGateVerdict {
  const { settings, ledger, nowMs } = ctx;
  if (!settings.enabled || !settings.callInviteEnabled || settings.callDailyCap <= 0) {
    return { allow: false, reason: 'call-disabled' };
  }
  if (!ctx.voiceReady) return { allow: false, reason: 'voice-unconfigured' };
  if (ctx.voiceActive) return { allow: false, reason: 'voice-active' };
  if (ctx.focusQuiet) return { allow: false, reason: 'focus-quiet' };
  if (!ctx.allowQuietHours && isQuietHour(new Date(nowMs).getHours(), settings.quietFromHour, settings.quietToHour)) {
    return { allow: false, reason: 'quiet-hours' };
  }
  if (ledger.consecutiveDismissals >= DISMISS_BACKOFF_THRESHOLD) {
    return { allow: false, reason: 'backed-off' };
  }
  if (ledger.callSentCount >= settings.callDailyCap) {
    return { allow: false, reason: 'call-cap' };
  }
  if (ctx.uiBusy) return { allow: false, reason: 'ui-busy' };
  if (ledger.lastCallAt !== null && nowMs - ledger.lastCallAt < CALL_MIN_SPACING_MS) {
    return { allow: false, reason: 'call-spacing' };
  }
  return { allow: true };
}

export interface BuildCallInviteInput {
  scene: ProactiveCallScene;
  nowMs: number;
  ringtone: boolean;
  memoryId?: number;
  snippet?: string;
  fullText?: string;
  stockTargetName?: string;
  stockDropPctAbs?: number;
  stockWorstTrigger?: string | null;
}

export function buildProactiveCallInvite(input: BuildCallInviteInput): {
  bubble: PetBubbleDTO;
  brief: VoiceCallBrief;
  itemKey: string;
} {
  const { scene, nowMs, ringtone } = input;
  const briefId = `call-${scene}-${nowMs}`;
  const expiresAt = nowMs + CALL_INVITE_TTL_MS;

  if (scene === 'promise' && input.snippet) {
    const snippet = input.snippet.trim().slice(0, 24);
    const full = (input.fullText ?? input.snippet).trim().slice(0, 80);
    const title = '刘看山来电 · 记着的事';
    const brief: VoiceCallBrief = {
      id: briefId,
      scene,
      title,
      summary: `挂念约定「${snippet}」`,
      contextPrompt: `本次是你主动打给用户的语音电话。来电原因：之前用户记下过一条约定「${full}」，现在到了时间，你想轻声问问进展或有没有需要一起理一下的地方。不要催促，不要说教。`,
      openingPrompt: `用户刚接听了你的主动来电。请你直接先轻声开口，围绕约定「${snippet}」自然问候一句，1 到 2 句简短口语即可，严格用第三人称称呼自己为“刘看山”，不用“我”。`,
      fallbackChatText: `之前记着的「${full}」，刘看山打来问问进展`,
      memoryId: input.memoryId,
      createdAt: nowMs,
    };
    return {
      itemKey: input.memoryId ? `promise:${input.memoryId}` : `call:promise:${nowMs}`,
      brief,
      bubble: {
        id: briefId,
        kind: 'call-invite',
        memoryId: input.memoryId,
        text: `之前约好的「${snippet}」，刘看山打来语音，方不方便接两句？`,
        promptText: brief.fallbackChatText,
        ttlMs: CALL_INVITE_TTL_MS,
        callMeta: { briefId, scene, title, ringtone, expiresAt },
        actions: [
          { id: 'call:accept', label: '接听聊聊', emphasis: 'primary' },
          { id: 'promise:done', label: '已搞定', emphasis: 'subtle' },
          { id: 'call:decline', label: '先忙着', emphasis: 'subtle' },
        ],
      },
    };
  }

  if (scene === 'late-night') {
    const title = '刘看山深夜来电';
    const brief: VoiceCallBrief = {
      id: briefId,
      scene,
      title,
      summary: '深夜轻声提醒收尾歇着',
      contextPrompt:
        '本次是你深夜主动打给用户的语音电话。来电原因：已经很晚了，你注意到用户还在电脑前没歇着，想陪用户轻声说两句、帮着把收尾念头放下来早点睡。语气温柔克制，不讲大道理，不责备熬夜。',
      openingPrompt:
        '用户刚接听了你的深夜来电。请直接先轻声开口，提醒夜深了、陪着收个尾早点歇着，1 到 2 句短话，严格用第三人称“刘看山”，不用“我”。',
      fallbackChatText: '夜很深了，刘看山陪着聊两句，收个尾早点歇着',
      createdAt: nowMs,
    };
    return {
      itemKey: 'call:late-night',
      brief,
      bubble: {
        id: briefId,
        kind: 'call-invite',
        text: '夜很深了，刘看山想打两句语音陪着收个尾，接吗？',
        promptText: brief.fallbackChatText,
        ttlMs: CALL_INVITE_TTL_MS,
        callMeta: { briefId, scene, title, ringtone, expiresAt },
        actions: [
          { id: 'call:accept', label: '接听聊两句', emphasis: 'primary' },
          { id: 'call:sleep', label: '这就去睡', emphasis: 'subtle' },
          { id: 'call:decline', label: '先忙着', emphasis: 'subtle' },
        ],
      },
    };
  }

  if (scene === 'stock-comfort') {
    const targetName = (input.stockTargetName ?? '持仓标的').trim();
    const pctAbs = typeof input.stockDropPctAbs === 'number' && Number.isFinite(input.stockDropPctAbs)
      ? Math.abs(input.stockDropPctAbs)
      : 3.5;
    const habitTip = input.stockWorstTrigger
      ? `账本里「${input.stockWorstTrigger}」时最容易吃亏，`
      : '先别一直盯着分时图，';
    const title = '刘看山来电 · 歇口气';
    const brief: VoiceCallBrief = {
      id: briefId,
      scene,
      title,
      summary: `${targetName}回撤 ${pctAbs.toFixed(2)}%，语音稳稳情绪`,
      contextPrompt: `本次是你主动打给用户的语音电话。来电原因：${targetName}今日下跌约 ${pctAbs.toFixed(2)}%${input.stockWorstTrigger ? `（用户账本历史易吃亏习惯：${input.stockWorstTrigger}）` : ''}，你想先帮用户把情绪稳住、离开分时图喘口气。硬红线：严禁荐股、严禁预测涨跌、严禁给买卖点或目标价、绝不提任何具体资金金额。`,
      openingPrompt: `用户刚接听了你的语音来电。请围绕${targetName}跌了 ${pctAbs.toFixed(2)}% 先温柔递个台阶、帮用户离开分时图缓口气，绝不预测行情也不讲大道理，1 到 2 句短话，严格用第三人称“刘看山”，不用“我”。`,
      fallbackChatText: `今天持仓跌得有点闷（${targetName} 跌了 ${pctAbs.toFixed(2)}%），刘看山陪着聊两句，不用讲大道理也不预测行情`,
      createdAt: nowMs,
    };
    return {
      itemKey: `call:stock:${targetName}`,
      brief,
      bubble: {
        id: briefId,
        kind: 'call-invite',
        text: `${targetName}跌了 ${pctAbs.toFixed(2)}%。${habitTip}要不要接个语音缓两分钟？`,
        promptText: brief.fallbackChatText,
        ttlMs: CALL_INVITE_TTL_MS,
        callMeta: { briefId, scene, title, ringtone, expiresAt },
        actions: [
          { id: 'call:accept', label: '接听聊聊', emphasis: 'primary' },
          { id: 'stock:open-review', label: '去写复盘', emphasis: 'subtle' },
          { id: 'stock:quiet-today', label: '今日别提行情', emphasis: 'danger' },
        ],
      },
    };
  }

  if (scene === 'note' && input.snippet) {
    const snippet = input.snippet.trim().slice(0, 24);
    const full = (input.fullText ?? input.snippet).trim().slice(0, 80);
    const title = '刘看山来电 · 翻到旧纸条';
    const brief: VoiceCallBrief = {
      id: briefId,
      scene,
      title,
      summary: `聊起旧纸条「${snippet}」`,
      contextPrompt: `本次是你主动打给用户的语音电话。来电原因：你翻到之前记录的一张纸条「${full}」，想自然问问这件事最近怎么样、有没有想顺口聊两句的。不要机械套写作催更模板。`,
      openingPrompt: `用户刚接听了你的主动来电。请自然提起之前记着的「${snippet}」轻声打个招呼，1 到 2 句短话，严格用第三人称“刘看山”，不用“我”。`,
      fallbackChatText: `接着之前记过的「${full}」，刘看山陪着聊两句`,
      memoryId: input.memoryId,
      createdAt: nowMs,
    };
    return {
      itemKey: input.memoryId ? `note:${input.memoryId}` : `call:note:${nowMs}`,
      brief,
      bubble: {
        id: briefId,
        kind: 'call-invite',
        memoryId: input.memoryId,
        text: `刘看山翻到之前的纸条「${snippet}」，方便接语音聊两句吗？`,
        promptText: brief.fallbackChatText,
        ttlMs: CALL_INVITE_TTL_MS,
        callMeta: { briefId, scene, title, ringtone, expiresAt },
        actions: [
          { id: 'call:accept', label: '接听聊聊', emphasis: 'primary' },
          { id: 'nudge:open', label: '转文字聊', emphasis: 'subtle' },
          { id: 'call:decline', label: '先忙着', emphasis: 'subtle' },
        ],
      },
    };
  }

  const title = '刘看山打来语音';
  const brief: VoiceCallBrief = {
    id: briefId,
    scene: 'checkin',
    title,
    summary: '桌边轻声问候',
    contextPrompt:
      '本次是你主动打给用户的语音电话。来电原因：你在桌边陪着歇了一会儿，趁用户停手空隙想轻声打个招呼、问问忙得顺不顺手，或者一起挑条轻松话题聊两分钟。',
    openingPrompt:
      '用户刚接听了你的主动来电。请先轻声打个招呼，问问手头忙得怎么样或要不要歇两分钟聊句闲话，1 到 2 句短话，严格用第三人称“刘看山”，不用“我”。',
    fallbackChatText: '刘看山在桌边歇了一会儿，聊两句今天手头忙得怎么样',
    createdAt: nowMs,
  };
  return {
    itemKey: 'call:checkin',
    brief,
    bubble: {
      id: briefId,
      kind: 'call-invite',
      text: '刘看山在桌边歇了一会儿，方不方便接通语音聊两句？',
      promptText: brief.fallbackChatText,
      ttlMs: CALL_INVITE_TTL_MS,
      callMeta: { briefId, scene: 'checkin', title, ringtone, expiresAt },
      actions: [
        { id: 'call:accept', label: '接听聊聊', emphasis: 'primary' },
        { id: 'nudge:open', label: '转文字聊', emphasis: 'subtle' },
        { id: 'call:decline', label: '先忙着', emphasis: 'subtle' },
      ],
    },
  };
}

/** 把长期核心记忆、禁忌边界、近期对话与主动来电背景拼成完整实时语音 instructions */
export function buildVoiceSessionInstructions(opts: {
  persona: string;
  coreMemories?: readonly string[];
  boundaries?: readonly string[];
  recentDialogue?: readonly DialogueTurn[];
  callBrief?: VoiceCallBrief | null;
}): string {
  const sections: string[] = [opts.persona.trim()];

  const boundaries = (opts.boundaries ?? []).map((b) => b.trim()).filter(Boolean).slice(0, 8);
  if (boundaries.length) {
    sections.push(`绝对不要主动提起的话题边界：\n${boundaries.map((b) => `- ${b}`).join('\n')}`);
  }

  const memories = (opts.coreMemories ?? []).map((m) => m.trim()).filter(Boolean).slice(0, 6);
  if (memories.length) {
    sections.push(`你记得的用户背景（仅自然相关时轻带，绝不机械复述）：\n${memories.map((m) => `- ${m}`).join('\n')}`);
  }

  const recent = (opts.recentDialogue ?? [])
    .filter((t) => t.content.trim().length > 0)
    .slice(-4)
    .map((t) => `${t.role === 'user' ? '用户' : '刘看山'}：${t.content.trim().slice(0, 100)}`);
  if (recent.length) {
    sections.push(`刚才的对话上下文（保持连贯，不要假装不记得）：\n${recent.join('\n')}`);
  }

  if (opts.callBrief) {
    sections.push(
      `【本次主动来电背景】\n${opts.callBrief.contextPrompt}\n规则：这是实时语音通话，开场控制在 1–2 句、总长 35 字以内，口语自然克制，严格第三人称“刘看山”，绝不用“我”。`,
    );
  }

  return sections.join('\n\n');
}

export function markCallInviteDispatched(
  ledger: CompanionLedger,
  nowMs: number,
  itemKey: string | null,
  manual: boolean,
  consumeSlot = false,
): CompanionLedger {
  const base = consumeSlot
    ? markNudgeDispatched(ledger, nowMs, itemKey, manual)
    : {
        ...ledger,
        cooldowns: itemKey ? { ...ledger.cooldowns, [itemKey]: nowMs } : ledger.cooldowns,
      };
  if (manual) return base;
  return {
    ...base,
    callSentCount: base.callSentCount + 1,
    lastCallAt: nowMs,
  };
}
