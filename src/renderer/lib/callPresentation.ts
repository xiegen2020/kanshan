import type { BubbleActionDTO, DesktopCallPhase, ProactiveCallScene } from '../../shared/apiTypes';
import type { KanshanMood } from '../components/KanshanRig';

export interface CallSceneMeta {
  badge: string;
  subtitle: string;
  tone: 'emerald' | 'indigo' | 'amber' | 'blue';
}

const SCENE_META: Record<ProactiveCallScene, CallSceneMeta> = {
  promise: { badge: '记着的事', subtitle: '约定时间到了，轻声问句进展', tone: 'blue' },
  'late-night': { badge: '深夜关怀', subtitle: '夜深了，陪着收个尾歇着', tone: 'indigo' },
  'stock-comfort': { badge: '歇口气', subtitle: '离开分时图，先稳稳情绪', tone: 'amber' },
  note: { badge: '旧纸条', subtitle: '翻到之前记下的那件事', tone: 'emerald' },
  checkin: { badge: '桌边问候', subtitle: '刘看山在桌边歇了一会儿', tone: 'emerald' },
};

export function callSceneMeta(scene?: ProactiveCallScene): CallSceneMeta {
  if (scene && scene in SCENE_META) return SCENE_META[scene];
  return { badge: '实时语音', subtitle: '刘看山桌面伙伴 · 语音连线', tone: 'blue' };
}

export interface PartitionedCallActions {
  accept: BubbleActionDTO;
  decline: BubbleActionDTO;
  secondary: BubbleActionDTO[];
}

export function partitionCallActions(actions?: readonly BubbleActionDTO[]): PartitionedCallActions {
  const list = actions ?? [];
  const accept = list.find((a) => a.id === 'call:accept') ?? {
    id: 'call:accept',
    label: '接听',
    emphasis: 'primary',
  };
  const decline = list.find((a) => a.id === 'call:decline') ?? {
    id: 'call:decline',
    label: '先忙着',
    emphasis: 'subtle',
  };
  const secondary = list.filter((a) => a.id !== 'call:accept' && a.id !== 'call:decline');
  return { accept, decline, secondary };
}

export function resolveCallRigMood(phase: DesktopCallPhase, micMuted: boolean): KanshanMood {
  if (phase === 'incoming') return 'calling';
  if (phase === 'connecting') return 'thinking';
  if (phase === 'speaking') return 'speaking';
  if (phase === 'error') return 'thinking';
  return micMuted ? 'muted' : 'calling';
}

export function formatCallStateLabel(phase: DesktopCallPhase, micMuted: boolean): string {
  if (phase === 'incoming') return '刘看山来电中…';
  if (phase === 'connecting') return '正在接通语音…';
  if (phase === 'speaking') return '刘看山说话中';
  if (phase === 'error') return '语音连接异常';
  return micMuted ? '麦克风已静音' : '正在聆听…';
}

export function formatCallDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export type CallMotionMode = 'ringing' | 'speaking' | 'listening';

/**
 * 将通话状态映射为视觉动效模式：
 * - incoming  -> ringing（来电响铃：活跃振铃 + 3D 声波弧）
 * - speaking  -> speaking（刘看山说话中：对话点头动态视频，无振铃弧）
 * - listening/connecting/error -> listening（用户说话 / 倾听态：人物完全静止专注倾听）
 */
export function resolveCallMotionMode(phase: DesktopCallPhase): CallMotionMode {
  if (phase === 'incoming') return 'ringing';
  if (phase === 'speaking') return 'speaking';
  return 'listening';
}

export interface CallBackdropSpec {
  /** 来电响铃时的静态封面（相对于 pet-sprites/） */
  relPath: string;
  /** 安静倾听 / 通话中无响铃声波弧的纯净静帧（相对于 pet-sprites/） */
  listenRelPath: string;
  /** 来电响铃时的 2.5D 无缝循环动态视频路径 */
  videoRelPath: string;
  /** 刘看山说话时的 2.5D 对话动态视频路径（无振铃弧） */
  talkVideoRelPath: string;
  /** 壁纸上半部分是否为深色，决定顶部标题文字配色 */
  isDarkTop: boolean;
  /** CSS object-position，保证刘看山主体完整居中且不被顶部文字或底部按钮遮挡 */
  focalPosition: string;
}

export function callBackdropSpec(scene?: ProactiveCallScene): CallBackdropSpec {
  if (scene === 'late-night') {
    return {
      relPath: 'covers/cover_pixar.png',
      listenRelPath: 'covers/cover_pixar.png',
      videoRelPath: 'covers/cover_pixar.mp4',
      talkVideoRelPath: 'covers/cover_pixar.mp4',
      isDarkTop: true,
      focalPosition: '50% 38%',
    };
  }
  return {
    relPath: 'covers/cover_3d_call.png',
    listenRelPath: 'covers/cover_3d_listen.png',
    videoRelPath: 'covers/cover_3d_call.mp4',
    talkVideoRelPath: 'covers/cover_3d_talk.mp4',
    isDarkTop: false,
    focalPosition: '52% 46%',
  };
}

export function resolveCallBackdropMedia(
  backdrop: CallBackdropSpec,
  mode: CallMotionMode,
): { imageRelPath: string; videoRelPath: string; animate: boolean } {
  if (mode === 'ringing') {
    return {
      imageRelPath: backdrop.relPath,
      videoRelPath: backdrop.videoRelPath,
      animate: true,
    };
  }
  if (mode === 'speaking') {
    return {
      imageRelPath: backdrop.listenRelPath,
      videoRelPath: backdrop.talkVideoRelPath,
      animate: true,
    };
  }
  // listening：用户说话期间，切纯净静帧并停止一切视频与 CSS 晃动，安静倾听
  return {
    imageRelPath: backdrop.listenRelPath,
    videoRelPath: backdrop.talkVideoRelPath,
    animate: false,
  };
}

export const CALL_SIDEBAR_DEFAULT_WIDTH = 340;
export const CALL_SIDEBAR_MIN_WIDTH = 280;
export const CALL_SIDEBAR_MAX_WIDTH = 520;

export function clampCallSidebarWidth(width: number, viewportWidth?: number): number {
  const safe = Number.isFinite(width) ? width : CALL_SIDEBAR_DEFAULT_WIDTH;
  const maxByViewport =
    typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? Math.max(CALL_SIDEBAR_MIN_WIDTH, Math.min(CALL_SIDEBAR_MAX_WIDTH, viewportWidth - 460))
      : CALL_SIDEBAR_MAX_WIDTH;
  return Math.round(Math.max(CALL_SIDEBAR_MIN_WIDTH, Math.min(maxByViewport, safe)));
}
