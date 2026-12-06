export type GuidedStepId =
  | 'call-trigger'
  | 'call-accept'
  | 'call-zhihu'
  | 'sync-focus'
  | 'nav-memory'
  | 'nav-stock'
  | 'nav-journal'
  | 'desk-reader';

export interface GuidedStepSpec {
  id: GuidedStepId;
  index: number;
  shortLabel: string;
  badge: string;
  title: string;
  instruction: string;
  summary: string;
  targetSelector: string;
  fallbackSelector?: string;
  preferredSide?: 'top' | 'bottom' | 'left' | 'right';
  /** 点击目标后是否先收起遮罩让用户清晰浏览当前页面，再点「下一步」继续 */
  inspectAfterClick?: boolean;
  inspectPrompt?: string;
  audioNote?: string;
}

export const GUIDED_STEPS: readonly GuidedStepSpec[] = [
  {
    id: 'call-trigger',
    index: 1,
    shortLabel: '主动来电',
    badge: '核心 01 / 08 · 主动打电话关心',
    title: '点这里，触发刘看山主动打来电话',
    instruction: '请直接点击箭头指向的「看山来电」真实按钮',
    summary: '不做被动问答框，也不靠人手动设闹钟——看山会记住约定与情绪节点，主动响铃给你打电话。',
    targetSelector: '[data-tour="desk-call-btn"]',
    preferredSide: 'top',
    audioNote: '演示说明：预设来电台词为豆包「云舟 2.0」原声录制，动态回复用机器 TTS；完整实时语音请进「真实体验」。',
  },
  {
    id: 'call-accept',
    index: 2,
    shortLabel: '接听电话',
    badge: '核心 01 / 08 · 接听看山来电',
    title: '点这里接听刘看山的语音来电',
    instruction: '请点击气泡里高亮的「接听演示通话」按钮',
    summary: '接听后右侧展开 3D 动态通话侧栏并播报豆包原声，左侧同步打开草稿台准备边聊边写。',
    targetSelector: '[data-tour="call-accept"]',
    fallbackSelector: '[data-tour="call-accept-sidebar"]',
    preferredSide: 'left',
    audioNote: '通话栏上方有实时音源标注与「去真实体验」一键跳转。',
  },
  {
    id: 'call-zhihu',
    index: 3,
    shortLabel: '通话调知乎',
    badge: '核心 02 / 08 · 通话中调用知乎能力',
    title: '不用挂电话！点这里当场调知乎并落草稿',
    instruction: '请点击通话栏里箭头指向的「通话中调知乎 & 落草稿」按钮',
    summary: '在电话里直接调知乎热榜缺口与王小明长评（「报人不报数」），左侧草稿台实时落笔并标出 [c3] 出处，发布权 100% 归人。',
    targetSelector: '[data-tour="call-zhihu-btn"]',
    preferredSide: 'left',
    inspectAfterClick: true,
    inspectPrompt: '已调用知乎热榜 & 评论并写入左侧草稿（带 [c3] 引用），听完/看完点下一步 →',
    audioNote: '演示固定段播豆包原声，自己打字/语音插话走机器 TTS；想体验真人低延迟双向打断请点上方「去真实体验」。',
  },
  {
    id: 'sync-focus',
    index: 4,
    shortLabel: '同步桌宠',
    badge: '核心 03 / 08 · 你做什么它也做什么',
    title: '点这里模拟「写代码专注」，看桌宠同频静默',
    instruction: '请点击底部任务栏高亮的「写代码专注」按钮',
    summary: '桌宠实时感知前台场景：你写代码它也埋头工作并自动静音不打扰；平时在桌角可拖动、轻戳、右键换二次元/像素装扮，也能直接打字开聊。',
    targetSelector: '[data-tour="desk-scene-coding"]',
    fallbackSelector: '[data-tour="desk-pet"]',
    preferredSide: 'top',
    inspectAfterClick: true,
    inspectPrompt: '右下角刘看山已切到专注工作静默态（不弹打扰气泡），看完点下一步进入工作台 →',
  },
  {
    id: 'nav-memory',
    index: 5,
    shortLabel: '情感记忆',
    badge: '核心 04 / 08 · 有温度的共同记忆与边界',
    title: '点左侧「情感陪伴」，查看纸条墙与闭嘴边界',
    instruction: '请点击工作台左侧栏高亮的「情感陪伴」入口',
    summary: '用可撕掉的共同记忆纸条与承诺提醒替代打卡；说一句「别提了」立刻永久静音；高危情绪本地直弹 12356 公益热线，零幻觉、不入记忆。',
    targetSelector: '[data-tour="nav-memory"]',
    preferredSide: 'right',
    inspectAfterClick: true,
    inspectPrompt: '这里就是「情感陪伴」真实入口（纸条墙、承诺、闭嘴边界），看完点下一步 →',
  },
  {
    id: 'nav-stock',
    index: 6,
    shortLabel: '炒股陪伴',
    badge: '核心 05 / 08 · MCP + Skill 扩展底座',
    title: '点左侧「持仓复盘」，看 MCP 扩展与情绪降温',
    instruction: '请点击左侧「扩展技能」下高亮的「持仓复盘」入口',
    summary: '内置 L0/L1/L2 工具池与只读同花顺 MCP，提供涨红跌绿 FIFO 持仓账本、下单情绪归因与波动主动安抚——严守红线：只降温复盘，绝不荐股。',
    targetSelector: '[data-tour="nav-stock"]',
    preferredSide: 'right',
    inspectAfterClick: true,
    inspectPrompt: '这里就是「持仓复盘」真实入口（已触发情绪降温提醒），看完点下一步 →',
  },
  {
    id: 'nav-journal',
    index: 7,
    shortLabel: '每日日记',
    badge: '核心 06 / 08 · 每日轨迹日记与漫画手帐',
    title: '点左侧「手帐导出」，看每日日记与 4/6 格漫画',
    instruction: '请点击左侧栏高亮的「手帐导出」入口',
    summary: '每天按真实聊天、查证、写稿与投喂记录生成刘看山第三人称日记、多格漫画分镜与复古纸纹 PNG 分享卡。',
    targetSelector: '[data-tour="nav-journal"]',
    preferredSide: 'right',
    inspectAfterClick: true,
    inspectPrompt: '这里就是「每日日记 & 手帐导出」真实入口，看完点下一步看最后一项桌面划词 →',
  },
  {
    id: 'desk-reader',
    index: 8,
    shortLabel: '划词提效',
    badge: '核心 07 / 08 · 连上鼠标随划随学',
    title: '在左侧阅读窗里用鼠标划选任意一句试试！',
    instruction: '在亮起的知乎文章里拖选一段文字，体验桌面划词浮标（也可直接结束进入真实体验）',
    summary: '选中文字立刻弹浮标：一键查知乎共识盲区、囤素材篮、记记忆或问刘看山。Windows 原生版可在任意软件里全局划词并支持透明桌宠穿透。',
    targetSelector: '[data-tour="desk-reader"]',
    preferredSide: 'right',
    inspectAfterClick: false,
  },
] as const;
