import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { TurnProgressEventDTO } from '../shared/apiTypes.js';

function onChannel<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('pet', {
  // —— 应用状态与开关 ——
  getStatus: () => ipcRenderer.invoke('app:status'),
  setSkin: (skin: unknown) => ipcRenderer.invoke('app:setSkin', skin),
  setDemoMode: (on: unknown) => ipcRenderer.invoke('app:setDemoMode', on),

  // —— 三通道对话与语音/ASR ——
  submitTurn: (turn: unknown) => ipcRenderer.invoke('turn:submit', turn),
  toggleVoice: () => ipcRenderer.invoke('ui:toggleVoice'),
  setAudioMode: (mode: unknown) => ipcRenderer.invoke('voice:setAudioMode', mode),
  setVoiceSpeaker: (voiceId: string) => ipcRenderer.invoke('voice:setSpeaker', voiceId),
  setVoiceMicMuted: (muted: boolean) => ipcRenderer.invoke('voice:setMicMuted', muted),
  interruptVoice: () => ipcRenderer.invoke('voice:interrupt'),
  getAsrConfig: () => ipcRenderer.invoke('asr:config'),
  transcribeAudio: (pcmBase64: string) => ipcRenderer.invoke('asr:transcribe', pcmBase64),

  // —— 多模态视觉与截屏 ——
  attachImage: (input: unknown) => ipcRenderer.invoke('vision:attach', input),
  captureClipboardImage: () => ipcRenderer.invoke('vision:clipboard'),
  captureScreen: () => ipcRenderer.invoke('vision:screenshot'),
  listInboxImages: () => ipcRenderer.invoke('vision:inbox'),

  // —— 知乎雷达与草稿台 ——
  fetchComments: (opts?: unknown) => ipcRenderer.invoke('zhihu:comments', opts),
  pasteComments: (rawText: string) => ipcRenderer.invoke('zhihu:commentsPaste', rawText),
  suggestReply: (input: unknown) => ipcRenderer.invoke('zhihu:replyCoach', input),
  fetchHotTopic: (opts?: unknown) => ipcRenderer.invoke('zhihu:hot', opts),
  fetchHotTopicList: (opts?: unknown) => ipcRenderer.invoke('zhihu:hotList', opts),
  searchZhihu: (input: unknown) => ipcRenderer.invoke('zhihu:search', input),
  answerZhida: (input: unknown) => ipcRenderer.invoke('zhihu:answer', input),
  recommendZhihuQuestions: (input?: unknown) => ipcRenderer.invoke('zhihu:questionRecommend', input),
  fetchZhihuQuestionAnswers: (input: unknown) => ipcRenderer.invoke('zhihu:questionAnswers', input),
  fetchZhihuMeOverview: () => ipcRenderer.invoke('zhihu:meOverview'),
  analyzeDraftMaterials: (comments: unknown, opts?: unknown) => ipcRenderer.invoke('draft:analyze', comments, opts),
  researchDraftTopic: (input: unknown) => ipcRenderer.invoke('draft:research', input),
  saveManualDraftEdit: (input: unknown) => ipcRenderer.invoke('draft:manualEdit', input),
  restoreDraftRevision: (draftId: string, revisionId: string) => ipcRenderer.invoke('draft:restoreRevision', draftId, revisionId),
  reviseDraftGlobally: (input: unknown) => ipcRenderer.invoke('draft:globalRevise', input),
  updateDraftStatus: (draftId: string, status: unknown) => ipcRenderer.invoke('draft:status', draftId, status),
  deleteDraft: (draftId: string) => ipcRenderer.invoke('draft:delete', draftId),
  generateDraftCover: (input: unknown) => ipcRenderer.invoke('draft:cover', input),
  formatDraftForPublish: (input: unknown) => ipcRenderer.invoke('draft:formatPublish', input),
  extractStyleCard: (samples: unknown) => ipcRenderer.invoke('draft:styleCard', samples),
  generateDraft: (input: unknown) => ipcRenderer.invoke('draft:generate', input),
  rewriteDraftSection: (input: unknown) => ipcRenderer.invoke('draft:rewrite', input),
  reviewDraft: (input: unknown) => ipcRenderer.invoke('draft:review', input),
  getWritingProfile: (framework?: unknown) => ipcRenderer.invoke('draft:profile', framework),
  confirmWritingRule: (ruleId: string, confirmed: boolean) => ipcRenderer.invoke('draft:ruleConfirm', ruleId, confirmed),
  muteWritingRule: (ruleId: string) => ipcRenderer.invoke('draft:ruleMute', ruleId),
  clearSavedStyleCard: () => ipcRenderer.invoke('draft:styleClear'),
  crossPostDraft: (input: unknown) => ipcRenderer.invoke('draft:crossPost', input),
  listDrafts: () => ipcRenderer.invoke('draft:list'),

  // —— 共同记忆、日记、喂饭、手帐 ——
  listMemories: (kind?: unknown) => ipcRenderer.invoke('memory:list', kind),
  addMemory: (input: unknown) => ipcRenderer.invoke('memory:add', input),
  updateMemory: (id: number, patch: unknown) => ipcRenderer.invoke('memory:update', id, patch),
  removeMemory: (id: number, addBoundary?: boolean) => ipcRenderer.invoke('memory:remove', id, addBoundary),
  muteTopic: (topic: string, reason?: string) => ipcRenderer.invoke('memory:mute', topic, reason),
  clearMemories: () => ipcRenderer.invoke('memory:clear'),
  listPaperNotes: () => ipcRenderer.invoke('memory:notes'),
  listDuePromises: () => ipcRenderer.invoke('memory:promises'),
  listDiary: () => ipcRenderer.invoke('diary:list'),
  getDailySchedule: (date?: string) => ipcRenderer.invoke('diary:schedule', date),
  generateTodayDiary: () => ipcRenderer.invoke('diary:generate'),
  generateDiaryComic: (input?: unknown) => ipcRenderer.invoke('diary:comic', input),
  feedPet: (food: string) => ipcRenderer.invoke('feed:pet', food),
  listFeeds: () => ipcRenderer.invoke('feed:list'),
  getJournalPayload: () => ipcRenderer.invoke('journal:payload'),

  // —— L1 技能、L2 MCP、桌面专注感知 ——
  listSkills: () => ipcRenderer.invoke('skills:list'),
  toggleSkill: (name: string, load: boolean) => ipcRenderer.invoke('skills:toggle', name, load),
  installSkill: (input: unknown) => ipcRenderer.invoke('skills:install', input),
  removeSkill: (name: string) => ipcRenderer.invoke('skills:remove', name),
  listMcpServers: () => ipcRenderer.invoke('mcp:list'),
  listMcpPresets: () => ipcRenderer.invoke('mcp:presets'),
  installMcpPreset: (presetId: string) => ipcRenderer.invoke('mcp:installPreset', presetId),
  upsertMcpServer: (cfg: unknown) => ipcRenderer.invoke('mcp:upsert', cfg),
  toggleMcpServer: (name: string, enable: boolean) => ipcRenderer.invoke('mcp:toggle', name, enable),
  removeMcpServer: (name: string) => ipcRenderer.invoke('mcp:remove', name),
  getFocusSnapshot: () => ipcRenderer.invoke('focus:snapshot'),
  setManualDnd: (on: boolean) => ipcRenderer.invoke('focus:dnd', on),
  getCompanionSnapshot: () => ipcRenderer.invoke('companion:snapshot'),
  updateCompanionSettings: (patch: unknown) => ipcRenderer.invoke('companion:update', patch),
  triggerCompanionNudge: () => ipcRenderer.invoke('companion:trigger'),
  triggerCompanionCall: (scene?: unknown) => ipcRenderer.invoke('companion:triggerCall', scene),
  getStockCompanionSnapshot: () => ipcRenderer.invoke('companion:stockSnapshot'),
  updateStockCompanionSettings: (patch: unknown) => ipcRenderer.invoke('companion:stockUpdate', patch),
  triggerStockCompanionPulse: (mode?: unknown) => ipcRenderer.invoke('companion:stockTrigger', mode),
  handleBubbleAction: (input: unknown) => ipcRenderer.invoke('bubble:action', input),
  pokePet: () => ipcRenderer.invoke('pet:poke'),

  // —— 炒股持仓/行情/复盘 与 AI 画梦（Batch 2） ——
  fetchStockSnapshot: () => ipcRenderer.invoke('stock:snapshot'),
  upsertHolding: (input: unknown) => ipcRenderer.invoke('stock:upsert', input),
  importHoldingsCsv: (csv: string) => ipcRenderer.invoke('stock:importCsv', csv),
  removeHolding: (symbol: string) => ipcRenderer.invoke('stock:remove', symbol),
  reviewStocks: (riskProfile?: string) => ipcRenderer.invoke('stock:review', riskProfile),
  getTradingLedger: (refreshQuotes?: boolean) => ipcRenderer.invoke('ledger:snapshot', refreshQuotes),
  recordTrade: (input: unknown) => ipcRenderer.invoke('ledger:trade', input),
  deleteTrade: (id: number) => ipcRenderer.invoke('ledger:tradeDelete', id),
  setCashBalance: (cash: number) => ipcRenderer.invoke('ledger:cash', cash),
  importLedgerCsv: (csv: string) => ipcRenderer.invoke('ledger:importCsv', csv),
  saveTradeReview: (input: unknown) => ipcRenderer.invoke('ledger:review', input),
  saveTradePlan: (input: unknown) => ipcRenderer.invoke('ledger:plan', input),
  updateTradePlanStatus: (id: number, status: unknown) => ipcRenderer.invoke('ledger:planStatus', id, status),
  seedSampleLedger: () => ipcRenderer.invoke('ledger:seed'),
  formatShareReview: (day?: string) => ipcRenderer.invoke('ledger:shareText', day),
  reviewTradingLedger: (riskProfile?: string) => ipcRenderer.invoke('ledger:aiReview', riskProfile),
  getThsMcpStatus: () => ipcRenderer.invoke('ledger:mcpStatus'),
  connectThsMcp: (input: unknown) => ipcRenderer.invoke('ledger:mcpConnect', input),
  syncThsMcp: (input: unknown) => ipcRenderer.invoke('ledger:mcpSync', input),
  listDreams: () => ipcRenderer.invoke('dream:list'),
  paintDream: (hint?: string) => ipcRenderer.invoke('dream:paint', hint),

  // —— 划词知乎快搜 + 本地全库检索 + 轨迹记录 + 囤料篮/连招/压缩卡/本地目录/极速闪念/导出 ——
  quickSearch: (input: unknown) => ipcRenderer.invoke('quicksearch:run', input),
  executeSelectionAction: (input: unknown) => ipcRenderer.invoke('quicksearch:action', input),
  getQuickSearchSnapshot: (filter?: unknown) => ipcRenderer.invoke('quicksearch:snapshot', filter),
  updateQuickSearchSettings: (patch: unknown) => ipcRenderer.invoke('quicksearch:settings', patch),
  updateSelectionRecord: (id: number, patch: unknown) => ipcRenderer.invoke('quicksearch:recordUpdate', id, patch),
  removeSelectionRecord: (id: number) => ipcRenderer.invoke('quicksearch:recordRemove', id),
  clearSelectionRecords: () => ipcRenderer.invoke('quicksearch:recordClear'),
  addToBasket: (input: unknown) => ipcRenderer.invoke('quicksearch:basketAdd', input),
  updateBasketItem: (id: number, patch: unknown) => ipcRenderer.invoke('quicksearch:basketUpdate', id, patch),
  removeBasketItem: (id: number) => ipcRenderer.invoke('quicksearch:basketRemove', id),
  clearBasket: () => ipcRenderer.invoke('quicksearch:basketClear'),
  prepareBasketDraftComments: (ids?: number[]) => ipcRenderer.invoke('quicksearch:basketDraftComments', ids),
  summarizeZhihuHits: (input: unknown) => ipcRenderer.invoke('quicksearch:digest', input),
  runSelectionMacro: (input: unknown) => ipcRenderer.invoke('quicksearch:macroRun', input),
  reindexLocalVault: () => ipcRenderer.invoke('quicksearch:vaultReindex'),
  pickVaultFolder: () => ipcRenderer.invoke('quicksearch:vaultPickFolder'),
  openVaultFile: (filePath: string, lineNumber?: number) => ipcRenderer.invoke('quicksearch:vaultOpenFile', filePath, lineNumber),
  submitQuickCapture: (input: unknown) => ipcRenderer.invoke('quickcapture:submit', input),
  openQuickCaptureOverlay: () => ipcRenderer.send('quickcapture:open'),
  exportMarkdownArchive: (outputDir?: string) => ipcRenderer.invoke('export:markdown', outputDir),
  getActivityHeatmap: (query?: unknown) => ipcRenderer.invoke('telemetry:heatmap', query),
  openExternalUrl: (url: string) => ipcRenderer.invoke('app:openExternal', url),
  revealInFolder: (targetPath: string) => ipcRenderer.invoke('app:revealInFolder', targetPath),

  // —— 划词悬浮迷你浮条 & 全局闪念窗口通信 ——
  openSelectionPill: (seedText?: string) => ipcRenderer.send('pill:open', seedText),
  openSelectionPillAtRect: (payload: { text: string; clientRect?: { x: number; y: number; width: number; height: number } }) =>
    ipcRenderer.send('pill:openAtRect', payload),
  pillQuickSearch: () => ipcRenderer.send('pill:zhihuSearch'),
  pillOpenMenu: () => ipcRenderer.send('pill:openMenu'),
  pillDismiss: () => ipcRenderer.send('pill:dismiss'),
  onPillData: (cb: (payload: { text: string; preview: string; sourceApp: string }) => void) =>
    onChannel('pill:data', cb),
  captureDismiss: () => ipcRenderer.send('capture:dismiss'),
  onCaptureOpen: (cb: (payload: { sourceApp?: string; seedText?: string }) => void) =>
    onChannel('capture:open', cb),

  // —— 桌面来电手机弹窗通信 ——
  getDesktopCallState: () => ipcRenderer.invoke('call:getState'),
  dismissDesktopCall: () => ipcRenderer.send('call:dismiss'),
  openStudioChatFromCall: () => ipcRenderer.send('call:openStudioChat'),
  onDesktopCallState: (cb: (state: unknown) => void) => onChannel('call:state', cb),
  onDesktopCallClose: (cb: () => void) => onChannel<void>('call:close', () => cb()),
  onPetCallZoom: (cb: (active: boolean) => void) => onChannel<boolean>('pet:callZoom', cb),

  // —— 宠物窗口物理交互 ——
  setHit: (over: boolean) => ipcRenderer.send('hit:update', { over }),
  setPetFocusable: (on: boolean) => ipcRenderer.send('pet:setFocusable', on),
  resetPetPosition: () => ipcRenderer.send('pet:resetPosition'),
  handoffToStudio: (payload: unknown) => ipcRenderer.send('studio:handoff', payload),
  dragStart: (p: { x: number; y: number }) => ipcRenderer.send('pet:dragStart', p),
  dragMove: (p: { x: number; y: number }) => ipcRenderer.send('pet:dragMove', p),
  dragEnd: () => ipcRenderer.send('pet:dragEnd'),
  closeChat: () => ipcRenderer.send('chat:hide'),
  openChat: () => ipcRenderer.send('chat:show'),
  minimizeStudio: () => ipcRenderer.send('studio:minimize'),
  toggleMaximizeStudio: () => ipcRenderer.invoke('studio:toggleMaximize'),
  isStudioMaximized: () => ipcRenderer.invoke('studio:isMaximized'),
  onStudioMaximized: (cb: (maximized: boolean) => void) => onChannel('studio:maximized', cb),
  setUiTheme: (theme: 'light' | 'dark') => ipcRenderer.send('ui:setTheme', theme),
  onUiTheme: (cb: (theme: 'light' | 'dark') => void) => onChannel('ui:theme', cb),
  petMenu: () => ipcRenderer.send('pet:menu'),
  petClick: () => ipcRenderer.send('pet:click'),
  togglePetSleep: () => ipcRenderer.send('ui:toggleSleep'),
  quitApp: () => ipcRenderer.send('ui:quit'),
  getManifest: () => ipcRenderer.invoke('pet:manifest'),
  getOnceStates: () => ipcRenderer.invoke('pet:onceStates'),

  // —— 语音底层桥（给 voice.ts 使用） ——
  voiceStart: (opts?: { callBriefId?: string }) => ipcRenderer.invoke('voice:start', opts),
  voiceToolCall: async (call: { callId: string; name: string; args: string }) => {
    const { name, args } = call;
    ipcRenderer.send('voice:toolProgress', { channel: 'voice', type: 'tool_start', name, args, ts: Date.now() });
    let ok = false;
    try {
      const result: { ok: boolean; output?: unknown; error?: string } = await ipcRenderer.invoke('voice:toolCall', call);
      ok = result.ok;
      return result;
    } finally {
      ipcRenderer.send('voice:toolProgress', { channel: 'voice', type: 'tool_end', name, ok, ts: Date.now() });
    }
  },
  voiceState: (p: unknown) => ipcRenderer.send('voice:state', p),
  voiceStop: () => ipcRenderer.send('voice:stop'),
  voiceTranscript: (p: unknown) => ipcRenderer.send('voice:transcript', p),

  // —— 主进程 → 渲染进程事件订阅 ——
  onTurnProgress: (cb: (event: TurnProgressEventDTO) => void) => onChannel('turn:progress', cb),
  onVoiceToggle: (cb: () => void) => onChannel<void>('voice:toggle', () => cb()),
  onVoiceStartCall: (cb: (payload: { callBriefId?: string }) => void) =>
    onChannel<{ callBriefId?: string }>('voice:startCall', cb),
  onVoiceSay: (cb: (text: string) => void) => onChannel<string>('voice:say', cb),
  onVoiceMicMute: (cb: (muted: boolean) => void) => onChannel<boolean>('voice:micMute', cb),
  onVoiceMode: (cb: (mode: 'speaker' | 'headset') => void) => onChannel<'speaker' | 'headset'>('voice:mode', cb),
  onVoiceSpeaker: (cb: (voice: string) => void) => onChannel<string>('voice:speaker', cb),
  onVoiceInterrupt: (cb: () => void) => onChannel<void>('voice:interrupt', () => cb()),
  onVoiceSyncTools: (cb: (session: unknown) => void) => onChannel<unknown>('voice:syncTools', cb),
  onSpriteState: (cb: (state: string) => void) => onChannel<string>('sprite:set', cb),
  onSay: (cb: (text: string) => void) => onChannel<string>('bubble:say', cb),
  onRichBubble: (cb: (payload: unknown) => void) => onChannel<unknown>('bubble:card', cb),
  onCursorSignal: (cb: (signal: unknown) => void) => onChannel<unknown>('pet:cursor', cb),
  onStudioHandoff: (cb: (payload: unknown) => void) => onChannel<unknown>('studio:handoff', cb),
  onSkinChange: (cb: (skin: 'anime' | 'pixel') => void) => onChannel<'anime' | 'pixel'>('pet:skin', cb),
  onVoiceTranscript: (cb: (ev: { role: 'user' | 'assistant'; text: string; final: boolean }) => void) =>
    onChannel('voice:transcript', cb),
  onAppEvent: (cb: (ev: string) => void) => onChannel<string>('app:event', cb),
});
