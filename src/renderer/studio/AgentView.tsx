import { useEffect, useRef, useState } from 'react';
import { Bell, Moon, PhoneCall, Plug, Plus, RefreshCw, ShieldCheck, Sparkles, Trash2, TrendingUp } from 'lucide-react';
import type {
  AppCategory,
  AppStatusDTO,
  CompanionRhythmSnapshotDTO,
  CompanionSettingsDTO,
  FocusSnapshotDTO,
  FocusState,
  InstallSkillInputDTO,
  McpPresetDTO,
  McpServerDTO,
  ProactiveCallScene,
  SkillDTO,
  StockCompanionSettingsDTO,
  StockPulseSnapshotDTO,
} from '../../shared/apiTypes';
import { api, errorMessage } from '../lib/api';
import { ActivityHeatmapCard } from './ActivityHeatmapCard';

const focusLabels: Record<FocusState, string> = {
  focus: '专注', normal: '日常', distracted: '分心', away: '离开', dnd: '勿扰',
};
const categoryLabels: Record<AppCategory, string> = {
  work: '工作', meeting: '会议', entertainment: '娱乐', system: '系统', unknown: '未知',
};
const gateLabels: Record<string, string> = {
  idle: '等待下次巡检',
  dispatched: '已轻敲桌边',
  'dispatched-call': '已升级为主动语音来电',
  manual: '已手动打招呼',
  disabled: '已关闭主动陪伴',
  'focus-quiet': '当前专注或勿扰，保持安静',
  'quiet-hours': '处于夜间免打扰时段',
  'backed-off': '今天已被婉拒两次，自动收手',
  'daily-cap': '今天已达提醒上限',
  'ui-busy': '工作室或语音正忙',
  'not-due': '还没到计划时间窗',
  'user-active': '正在操作电脑，不打断',
  'user-away': '离开电脑较久，暂不冒泡',
};
const callGateLabels: Record<string, string> = {
  idle: '待命（高关怀场景按门控发起）',
  'manual-call': '已手动发起语音来电邀约',
  'call:promise': '已就到期约定发起语音来电',
  'call:late-night': '已发起深夜关怀语音来电',
  'call:stock-comfort': '已发起持仓回撤语音安抚',
  'call:note': '已就旧纸条发起语音来电',
  'call:checkin': '已发起桌边语音问候',
  'call-disabled': '主动语音来电已关闭',
  'voice-unconfigured': '未配置豆包实时语音凭证',
  'voice-active': '当前已在实时语音通话中',
  'focus-quiet': '当前专注或勿扰，保持安静',
  'quiet-hours': '处于夜间免打扰时段',
  'backed-off': '今日已被婉拒两次，暂停来电',
  'call-cap': '今日自动来电已达上限',
  'ui-busy': '工作室正忙，暂不呼出',
  'call-spacing': '距上次来电不足 3 小时冷却',
  'call-declined': '上次来电已被婉拒',
  'call-missed': '上次来电超时未接已静默收起',
};
const stockGateLabels: Record<string, string> = {
  idle: '等待盘中或收盘巡检',
  'plan-hit': '触发了你预写的观察/止损位',
  'drop-comfort': '单只持仓回撤，已轻声安抚',
  'portfolio-drop-comfort': '组合整体承压，已轻声安抚',
  'surge-cool': '持仓大涨，已提示稳节奏',
  'post-close': '收盘后已轻声提醒复盘',
  'post-close-idle': '今日已复盘或波动平缓',
  'manual-plan-hit': '已手动模拟计划触价提醒',
  'manual-drop': '已手动模拟吃面安抚',
  'manual-surge': '已手动模拟吃肉降温',
  'manual-post-close': '已手动模拟收盘提醒',
  'manual-auto-drop': '已手动触发回撤安抚',
  'manual-auto-surge': '已手动触发大涨降温',
  'manual-auto-close': '已手动触发收盘提醒',
  disabled: '已关闭持仓情绪陪伴',
  'boundary-muted': '记忆边界已静音行情话题',
  'quiet-today': '今天已选择不提行情',
  'focus-quiet': '当前专注或勿扰，保持安静',
  'ui-busy': '工作室或语音正忙',
  'daily-cap': '今日持仓提醒已达上限',
  'no-positions': '还没有持仓记录',
  'market-closed': '非交易及收盘复盘时段',
  'calm-market': '持仓波动平缓，保持安静',
};
const clock = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium' });
const emptySkill: InstallSkillInputDTO = { name: '', description: '', whenToUse: '', instructions: '' };
const emptyServer = {
  name: '', transport: 'stdio' as McpServerDTO['transport'], command: '', args: '', env: '', url: '', headers: '', readOnly: true,
};

function parseMcpEntries(text: string, separator: '=' | ':'): Record<string, string> | undefined {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return undefined;

  return Object.fromEntries(lines.map((line, index) => {
    const splitAt = line.indexOf(separator);
    if (splitAt <= 0) {
      const format = separator === '=' ? 'KEY=VALUE' : 'Header: Value';
      throw new Error(`第 ${index + 1} 条配置应使用 ${format} 格式。`);
    }
    return [line.slice(0, splitAt).trim(), line.slice(splitAt + 1).trim()];
  }));
}

export function AgentView({ focus, dndPending, onDnd, status, onPoolChange, onNavigate }: {
  focus?: FocusSnapshotDTO;
  dndPending: boolean;
  onDnd: (on: boolean) => void;
  status?: AppStatusDTO;
  onPoolChange: () => Promise<void> | void;
  onNavigate?: (tab: string) => void;
}) {
  const [skills, setSkills] = useState<SkillDTO[]>();
  const [servers, setServers] = useState<McpServerDTO[]>();
  const [presets, setPresets] = useState<McpPresetDTO[]>();
  const [companion, setCompanion] = useState<CompanionRhythmSnapshotDTO>();
  const [stockPulse, setStockPulse] = useState<StockPulseSnapshotDTO>();
  const [skillForm, setSkillForm] = useState(emptySkill);
  const [serverForm, setServerForm] = useState(emptyServer);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [removing, setRemoving] = useState<McpServerDTO>();
  const busy = useRef(false);
  const removeDialog = useRef<HTMLDialogElement>(null);

  async function run(label: string, action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setPending(label);
    setError('');
    setNotice('');
    try { await action(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { busy.current = false; setPending(''); }
  }

  function load() {
    void run('正在读取技能、服务器与节律配置…', async () => {
      const results = await Promise.allSettled([
        api.listSkills().then(setSkills),
        api.listMcpServers().then(setServers),
        api.listMcpPresets().then(setPresets),
        api.getCompanionSnapshot().then(setCompanion),
        api.getStockCompanionSnapshot().then(setStockPulse),
      ]);
      const errors = results.flatMap((result) => result.status === 'rejected' ? [errorMessage(result.reason)] : []);
      if (errors.length) throw new Error([...new Set(errors)].join(' · '));
    });
  }

  useEffect(() => {
    load();
    return api.onAppEvent((ev) => {
      const type = typeof ev === 'string' ? ev : ev?.type;
      if (type === 'companion:changed') {
        void api.getCompanionSnapshot().then(setCompanion).catch(() => {});
        void api.getStockCompanionSnapshot().then(setStockPulse).catch(() => {});
      }
    });
  }, []);

  function patchCompanion(patch: Partial<CompanionSettingsDTO>) {
    void run('正在更新主动陪伴节律…', async () => {
      setCompanion(await api.updateCompanionSettings(patch));
      setNotice('节律设置已生效。');
    });
  }

  function triggerCheckIn() {
    void run('刘看山正在桌边打招呼…', async () => {
      const res = await api.triggerCompanionNudge();
      setCompanion(await api.getCompanionSnapshot());
      setNotice(res.bubble ? `已向桌宠发出轻提醒：「${res.bubble.text}」` : '暂未触发气泡。');
    });
  }

  function triggerCallInvite(scene: 'auto' | ProactiveCallScene = 'auto') {
    void run('刘看山正在发起来电邀约…', async () => {
      const res = await api.triggerCompanionCall(scene);
      setCompanion(await api.getCompanionSnapshot());
      setNotice(
        res.bubble
          ? `已发出语音来电邀约：「${res.bubble.text}」（桌面将弹出手机来电窗，浏览器在右侧来电栏显示，点「接听」才开麦）`
          : `暂未发起语音来电：${callGateLabels[res.reason] ?? res.reason}`,
      );
    });
  }

  function patchStockCompanion(patch: Partial<StockCompanionSettingsDTO>) {
    void run('正在更新持仓情绪陪伴设置…', async () => {
      setStockPulse(await api.updateStockCompanionSettings(patch));
      setNotice('持仓情绪陪伴设置已生效。');
    });
  }

  function triggerStockDemo(mode: 'auto' | 'plan-hit' | 'drop-comfort' | 'surge-cool' | 'post-close') {
    void run('刘看山正在按当前持仓试发桌边气泡…', async () => {
      const res = await api.triggerStockCompanionPulse(mode);
      setStockPulse(await api.getStockCompanionSnapshot());
      setNotice(
        res.bubble
          ? `已发出持仓情绪气泡：「${res.bubble.text}」`
          : `暂未触发：${stockGateLabels[res.reason] ?? res.reason}`,
      );
    });
  }

  function switchSkill(skill: SkillDTO) {
    void run('正在更新技能…', async () => {
      const result = await api.toggleSkill(skill.name, !skill.loaded);
      setSkills(result.skills);
      await onPoolChange();
      if (!result.ok) throw new Error(result.error || '无法更新技能。');
    });
  }

  function installSkill() {
    void run('正在安装自定义技能…', async () => {
      const name = skillForm.name.trim();
      const description = skillForm.description.trim();
      const whenToUse = skillForm.whenToUse.trim();
      if (!name || !description || !whenToUse || !skillForm.instructions.trim()) {
        throw new Error('请填写技能标识、简短描述、适用场景和 Markdown 正文。');
      }
      const result = await api.installSkill({ name, description, whenToUse, instructions: skillForm.instructions });
      setSkills(result.skills);
      if (!result.ok) throw new Error(result.error || '无法安装自定义技能。');
      setSkillForm(emptySkill);
      await onPoolChange();
      setNotice(`已安装自定义技能「${name}」，可以在列表中加载。`);
    });
  }

  function removeSkill(name: string) {
    void run('正在删除自定义技能…', async () => {
      const result = await api.removeSkill(name);
      setSkills(result.skills);
      if (!result.ok) throw new Error(result.error || '无法删除自定义技能。');
      await onPoolChange();
      setNotice(`已删除自定义技能「${name}」。`);
    });
  }

  function switchServer(name: string, enable: boolean) {
    void run('正在更新 MCP 连接…', async () => {
      const result = await api.toggleMcpServer(name, enable);
      setServers(result.servers);
      await onPoolChange();
      if (!result.ok) throw new Error(result.error || '无法更新 MCP 连接。');
    });
  }

  function installPreset(preset: McpPresetDTO) {
    void run('正在安装并连接 MCP…', async () => {
      const result = await api.installMcpPreset(preset.id);
      setServers(result.servers);
      await onPoolChange();
      if (!result.ok) throw new Error(result.error || '无法安装并连接 MCP。');
      setNotice(`已安装并连接 MCP「${preset.label}」。`);
    });
  }

  function addServer() {
    const { transport } = serverForm;
    const name = serverForm.name.trim();
    const command = serverForm.command.trim();
    const url = serverForm.url.trim();
    if (!name || (transport === 'stdio' ? !command : !url)) return;
    void run('正在保存 MCP 配置…', async () => {
      if (servers?.some((server) => server.name === name)) throw new Error('已有同名服务器，请换个名称。');
      if (transport === 'http' && !['http:', 'https:'].includes(new URL(url).protocol)) {
        throw new Error('地址需要使用 HTTP 或 HTTPS。');
      }
      const args = serverForm.args.split(/\r?\n/).map((arg) => arg.trim()).filter(Boolean);
      setServers(await api.upsertMcpServer(transport === 'stdio'
        ? { name, transport, enabled: false, command, args, env: parseMcpEntries(serverForm.env, '='), readOnly: serverForm.readOnly }
        : { name, transport, enabled: false, url, headers: parseMcpEntries(serverForm.headers, ':'), readOnly: serverForm.readOnly }));
      setServerForm(emptyServer);
      setNotice('已添加服务器，可以在列表中启用。');
      await onPoolChange();
    });
  }

  function removeServer() {
    if (!removing) return;
    removeDialog.current?.close();
    void run('正在删除 MCP 配置…', async () => {
      setServers(await api.removeMcpServer(removing.name));
      setRemoving(undefined);
      await onPoolChange();
    });
  }

  const cutoff = Date.now() - 10 * 60_000;
  const recent = focus?.recent.filter(({ ts }) => ts >= cutoff).sort((a, b) => b.ts - a.ts) ?? [];
  const disabled = Boolean(pending);

  return <section className="page-view" aria-labelledby="agent-heading">
    <header className="page-header">
      <div><h1 id="agent-heading">引擎室 · 扩展与感知</h1><p>Layer 3 底层能力审计：管理刘看山能用的技能、MCP 连接、陪伴节律与桌面感知。</p></div>
      <button className="button ghost" disabled={disabled} onClick={load}><RefreshCw />刷新扩展</button>
    </header>
    {pending && <p className="feedback" role="status">{pending}</p>}
    {error && <p className="feedback error" role="alert">{error}</p>}
    {notice && <p className="feedback" role="status">{notice}</p>}
    <ActivityHeatmapCard
      title="Token 消耗与活动遥测"
      subtitle="按天追踪方舟模型 Token（入 / 出 / 缓存 / 推理）与跨空间活动密度，可随时切换全部活动或单模块维度。"
      defaultMetric="tokens"
      defaultDays={182}
      demoMode={status?.demoMode}
      className="card"
      onNavigate={onNavigate}
    />
    <div className="agent-layout">
      <section className="card stack">
        <div className="section-header"><h2>L1 技能</h2>
          {status && <span className="tag">活动工具 {status.activeToolCount} / {status.maxTools}</span>}
        </div>
        {skills?.length === 0 && <p className="muted">技能目录中还没有可加载的技能。</p>}
        <ul className="ruled-list">{skills?.map((skill) => <li key={skill.name}>
          <div className="section-header">
            <div className="inline">
              <h3>{skill.name}</h3>
              <span className="tag">{skill.source === 'custom' ? '自定义' : '内置'}</span>
              <span className="tag">{skill.loaded ? '已加载' : '未加载'}</span>
            </div>
            <div className="inline">
              <button className="button ghost" disabled={disabled} onClick={() => switchSkill(skill)}>{skill.loaded ? '卸载' : '加载'}</button>
              {skill.source === 'custom' && (
                <button className="button danger" disabled={disabled} onClick={() => removeSkill(skill.name)}><Trash2 />删除</button>
              )}
            </div>
          </div>
          <p>{skill.description}</p>
          {skill.whenToUse && <dl className="detail-list"><dt>适用场景</dt><dd>{skill.whenToUse}</dd></dl>}
          {Boolean(skill.tools.length) && <div className="inline" aria-label="技能工具">
            {skill.tools.map((tool) => <code className="tag" key={tool}>{tool}</code>)}
          </div>}
        </li>)}</ul>
        <details className="disclosures">
          <summary>安装自定义技能（写入本地 SKILL.md）</summary>
          <form className="stack" onSubmit={(event) => { event.preventDefault(); installSkill(); }}>
            <div className="pair-grid">
              <label className="field">技能标识（英文/短横线）<input required disabled={disabled}
                placeholder="my-writing-guide" value={skillForm.name}
                onChange={(event) => setSkillForm({ ...skillForm, name: event.target.value })} /></label>
              <label className="field">简短描述<input required disabled={disabled} value={skillForm.description}
                onChange={(event) => setSkillForm({ ...skillForm, description: event.target.value })} /></label>
            </div>
            <label className="field">适用场景<input required disabled={disabled}
              placeholder="当用户说“按我的结构审稿”时加载" value={skillForm.whenToUse}
              onChange={(event) => setSkillForm({ ...skillForm, whenToUse: event.target.value })} /></label>
            <label className="field">技能规范正文（Markdown）<textarea required disabled={disabled} rows={4} value={skillForm.instructions}
              onChange={(event) => setSkillForm({ ...skillForm, instructions: event.target.value })} /></label>
            <button className="button primary align-start" disabled={disabled}><Plus />安装技能</button>
          </form>
        </details>
      </section>
      <section className="card stack">
        <h2><Plug />L2 MCP 客户端</h2>
        {Boolean(presets?.length) && <section className="stack">
          <h3>一键安装推荐 MCP</h3>
          <ul className="ruled-list">{presets?.map((preset) => {
            const server = servers?.find(({ name }) => name === preset.id);
            return <li key={preset.id}>
              <div className="section-header">
                <div className="inline"><strong>{preset.label}</strong><span className="tag">{preset.badge}</span></div>
                {server?.connected ? <span className="tag">已连接</span> : (
                  <button className="button ghost" disabled={disabled || !servers}
                    onClick={() => server ? switchServer(preset.id, true) : installPreset(preset)}>
                    {server ? '重新连接' : '一键安装并连接'}
                  </button>
                )}
              </div>
              <p className="muted">{preset.description}</p>
            </li>;
          })}</ul>
        </section>}
        {servers?.length === 0 && <p className="muted">还没有配置 MCP 服务器。</p>}
        <ul className="ruled-list">{servers?.map((server) => <li key={server.name}>
          <div className="section-header">
            <div className="inline">
              <h3>{server.name}</h3>
              <span className="tag">{server.transport === 'stdio' ? 'Stdio' : 'Streamable HTTP'}</span>
              {server.readOnly && <span className="tag success"><ShieldCheck style={{ width: 12, height: 12 }} /> 只读护栏</span>}
            </div>
            <span className={server.enabled && !server.connected ? 'tag warning' : 'tag'}>{server.connected ? '已连接' : server.enabled ? '未连接' : '已停用'}</span>
          </div>
          <p className="endpoint-text">{server.transport === 'stdio' ? server.command : server.url}</p>
          {server.error && <p className="feedback warning">{server.error}</p>}
          {server.tools.length ? <div className="inline" aria-label="已注册工具">
            {server.tools.map((tool) => <code className="tag" key={tool}>{tool}</code>)}
          </div> : <p className="muted">暂无已注册工具。</p>}
          {Boolean(server.blockedTools?.length) && <div className="inline" aria-label="已屏蔽危险工具">
            <span className="tag warning">已物理屏蔽写工具</span>
            {server.blockedTools!.map((tool) => <code className="tag" key={tool}>{tool}</code>)}
          </div>}
          <div className="inline">
            {server.enabled && !server.connected && (
              <button className="button ghost" disabled={disabled} onClick={() => switchServer(server.name, true)}>重新连接</button>
            )}
            <button className="button ghost" disabled={disabled} onClick={() => switchServer(server.name, !server.enabled)}>{server.enabled ? '停用' : '启用'}</button>
            <button className="button danger" disabled={disabled} onClick={() => {
              setRemoving(server);
              removeDialog.current?.showModal();
            }}><Trash2 />删除</button>
          </div>
        </li>)}</ul>
        <form className="stack promise-form" onSubmit={(event) => { event.preventDefault(); addServer(); }}>
          <h3>添加 MCP 服务器</h3>
          <div className="pair-grid">
            <label className="field">名称<input required value={serverForm.name} onChange={(event) => setServerForm({ ...serverForm, name: event.target.value })} /></label>
            <label className="field">传输方式<select value={serverForm.transport} onChange={(event) =>
              setServerForm({ ...serverForm, transport: event.target.value as McpServerDTO['transport'] })}>
              <option value="stdio">Stdio</option><option value="http">Streamable HTTP</option>
            </select></label>
          </div>
          {serverForm.transport === 'stdio' ? <>
            <label className="field">可执行命令<input required value={serverForm.command}
              onChange={(event) => setServerForm({ ...serverForm, command: event.target.value })} /></label>
            <label className="field">参数，每行一个<textarea rows={3} value={serverForm.args}
              onChange={(event) => setServerForm({ ...serverForm, args: event.target.value })} /></label>
            <label className="field">环境变量（每行 KEY=VALUE）<textarea rows={3} value={serverForm.env}
              onChange={(event) => setServerForm({ ...serverForm, env: event.target.value })} /></label>
          </> : <>
            <label className="field">服务器地址<input type="url" required value={serverForm.url}
              onChange={(event) => setServerForm({ ...serverForm, url: event.target.value })} /></label>
            <label className="field">HTTP 请求头（每行 Header: Value）<textarea rows={3} value={serverForm.headers}
              onChange={(event) => setServerForm({ ...serverForm, headers: event.target.value })} /></label>
          </>}
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={serverForm.readOnly}
              onChange={(event) => setServerForm({ ...serverForm, readOnly: event.target.checked })}
            />
            只读护栏（自动屏蔽 buy / sell / cancel 等下单写工具）
          </label>
          <button className="button primary align-start" disabled={disabled}><Plus />添加服务器</button>
        </form>
      </section>
    </div>
    <section className="card stack">
      <div className="section-header"><h2><Bell />主动陪伴节律</h2>
        <div className="inline">
          <button
            className="button ghost"
            disabled={disabled || !companion}
            onClick={() => triggerCallInvite('auto')}
          >
            <PhoneCall />试着打来语音
          </button>
          <button
            className="button ghost"
            disabled={disabled || !companion}
            onClick={triggerCheckIn}
          >
            <Sparkles />试着轻敲桌边
          </button>
          <button
            className="button ghost"
            aria-pressed={companion?.settings.enabled ?? false}
            disabled={disabled || !companion}
            onClick={() => companion && patchCompanion({ enabled: !companion.settings.enabled })}
          >
            {companion?.settings.enabled ? '主动陪伴已开' : '主动陪伴已关'}
          </button>
        </div>
      </div>
      <p className="muted">
        只在非专注、非勿扰、且轻度停手时轻冒泡；高关怀场景（到期约定 / 深夜关怀 / 持仓回撤安抚）可发出语音来电邀约，绝不静默开麦，需你点击「接听」才建立实时通话。
      </p>
      {companion && <>
        <dl className="focus-metrics">
          <div><dt>今日已轻敲</dt><dd>{companion.sentToday} / {companion.settings.dailyCap} 次</dd></div>
          <div><dt>今日主动来电</dt><dd>{companion.callsSentToday} / {companion.settings.callDailyCap} 次</dd></div>
          <div><dt>下个时间窗</dt><dd>{companion.nextSlotAt ? clock.format(companion.nextSlotAt) : '今日已结束'}</dd></div>
          <div><dt>最近门控</dt><dd>{gateLabels[companion.lastGateReason] ?? companion.lastGateReason}</dd></div>
          <div><dt>来电状态</dt><dd>{callGateLabels[companion.lastCallGateReason] ?? companion.lastCallGateReason}</dd></div>
        </dl>
        <div className="pair-grid">
          <label className="field">每日上限（次）
            <select
              disabled={disabled}
              value={companion.settings.dailyCap}
              onChange={(e) => patchCompanion({ dailyCap: Number(e.target.value) })}
            >
              {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 0 ? '关闭' : `${n} 次`}</option>)}
            </select>
          </label>
          <label className="field">停手等待（秒）
            <select
              disabled={disabled}
              value={companion.settings.minIdleSec}
              onChange={(e) => patchCompanion({ minIdleSec: Number(e.target.value) })}
            >
              {[30, 60, 90, 180, 300].map((sec) => <option key={sec} value={sec}>{sec} 秒</option>)}
            </select>
          </label>
          <label className="field">免打扰开始（时）
            <select
              disabled={disabled}
              value={companion.settings.quietFromHour}
              onChange={(e) => patchCompanion({ quietFromHour: Number(e.target.value) })}
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>
              ))}
            </select>
          </label>
          <label className="field">免打扰结束（时）
            <select
              disabled={disabled}
              value={companion.settings.quietToHour}
              onChange={(e) => patchCompanion({ quietToHour: Number(e.target.value) })}
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>
              ))}
            </select>
          </label>
          <label className="field">主动语音来电
            <select
              disabled={disabled}
              value={companion.settings.callInviteEnabled ? 'on' : 'off'}
              onChange={(e) => patchCompanion({ callInviteEnabled: e.target.value === 'on' })}
            >
              <option value="on">开启（高关怀场景发邀约）</option>
              <option value="off">关闭（仅文字气泡）</option>
            </select>
          </label>
          <label className="field">每日来电上限（次）
            <select
              disabled={disabled || !companion.settings.callInviteEnabled}
              value={companion.settings.callDailyCap}
              onChange={(e) => patchCompanion({ callDailyCap: Number(e.target.value) })}
            >
              {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n === 0 ? '关闭' : `${n} 次`}</option>)}
            </select>
          </label>
          <label className="field">来电轻提示音
            <select
              disabled={disabled || !companion.settings.callInviteEnabled}
              value={companion.settings.callRingtone ? 'on' : 'off'}
              onChange={(e) => patchCompanion({ callRingtone: e.target.value === 'on' })}
            >
              <option value="on">Windows 来电铃声</option>
              <option value="off">静音卡片</option>
            </select>
          </label>
        </div>
        {!companion.voiceReady && (
          <p className="muted">
            当前未检测到豆包实时语音凭证：自动巡检会保持文字气泡，手动点击「试着打来语音」后接听将自动降级为文字对话。
          </p>
        )}
        {companion.backedOff && (
          <p className="feedback warning">今天已连续婉拒 {companion.consecutiveDismissals} 次，刘看山今天不再主动打扰。</p>
        )}
      </>}
    </section>
    <section className="card stack">
      <div className="section-header"><h2><TrendingUp />持仓情绪陪伴</h2>
        <div className="inline">
          <button
            className="button ghost"
            aria-pressed={stockPulse?.settings.enabled ?? false}
            disabled={disabled || !stockPulse}
            onClick={() => stockPulse && patchStockCompanion({ enabled: !stockPulse.settings.enabled })}
          >
            {stockPulse?.settings.enabled ? '持仓陪伴已开' : '持仓陪伴已关'}
          </button>
        </div>
      </div>
      <p className="muted">
        盘中每 3 分钟读取一次本地持仓涨跌幅与你预写的交易计划：大跌先递台阶、大涨帮降温、15:05 收盘轻提醒复盘；桌面气泡永不展示资产与盈亏金额。
      </p>
      {stockPulse && <>
        <dl className="focus-metrics">
          <div>
            <dt>今日持仓气象</dt>
            <dd>
              {stockPulse.weightedDayPct !== null
                ? `${stockPulse.weightedDayPct > 0 ? '+' : ''}${stockPulse.weightedDayPct.toFixed(2)}%${stockPulse.moverName && stockPulse.moverPct !== null ? `（${stockPulse.moverName} ${stockPulse.moverPct > 0 ? '+' : ''}${stockPulse.moverPct.toFixed(1)}%）` : ''}`
                : '暂无当日行情'}
            </dd>
          </div>
          <div><dt>今日持仓轻敲</dt><dd>{stockPulse.sentToday} / {stockPulse.settings.dailyCap} 次</dd></div>
          <div><dt>最近状态</dt><dd>{stockGateLabels[stockPulse.lastReason] ?? stockPulse.lastReason}</dd></div>
        </dl>
        <div className="pair-grid">
          <label className="field">吃面安抚阈值（单只跌幅）
            <select
              disabled={disabled}
              value={stockPulse.settings.dropThresholdPct}
              onChange={(e) => patchStockCompanion({ dropThresholdPct: Number(e.target.value) })}
            >
              {[2, 3, 4, 5].map((n) => <option key={n} value={n}>跌超 -{n}%</option>)}
            </select>
          </label>
          <label className="field">吃肉降温阈值（单只涨幅）
            <select
              disabled={disabled}
              value={stockPulse.settings.surgeThresholdPct}
              onChange={(e) => patchStockCompanion({ surgeThresholdPct: Number(e.target.value) })}
            >
              {[3, 4, 5, 6].map((n) => <option key={n} value={n}>涨超 +{n}%</option>)}
            </select>
          </label>
          <label className="field">每日持仓气泡上限
            <select
              disabled={disabled}
              value={stockPulse.settings.dailyCap}
              onChange={(e) => patchStockCompanion({ dailyCap: Number(e.target.value) })}
            >
              {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 0 ? '关闭' : `${n} 次`}</option>)}
            </select>
          </label>
        </div>
        <div className="inline">
          <button className="button ghost" disabled={disabled} onClick={() => triggerStockDemo('plan-hit')}>
            <Sparkles />模拟计划触价
          </button>
          <button className="button ghost" disabled={disabled} onClick={() => triggerStockDemo('drop-comfort')}>
            <Sparkles />模拟吃面安抚
          </button>
          <button className="button ghost" disabled={disabled} onClick={() => triggerStockDemo('surge-cool')}>
            <Sparkles />模拟吃肉降温
          </button>
          <button className="button ghost" disabled={disabled} onClick={() => triggerStockDemo('post-close')}>
            <Sparkles />模拟收盘提醒
          </button>
        </div>
        {stockPulse.worstTrigger && (
          <p className="muted">历史账本识别到主要情绪失血点：「{stockPulse.worstTrigger}」，异动气泡会自动轻声带过这一点。</p>
        )}
        {stockPulse.topicMuted && (
          <p className="feedback warning">共同记忆已设置「股票/行情」静音边界，持仓气泡与对话背景已全面暂停。</p>
        )}
        {stockPulse.quietToday && (
          <p className="feedback warning">今天已点过「今天不提行情」，刘看山今日不再提股票，次日自动恢复。</p>
        )}
        <p className="muted" style={{ fontSize: '0.78rem' }}>{stockPulse.disclaimer}</p>
      </>}
    </section>
    <section className="card stack">
      <div className="section-header"><h2>桌面专注感知</h2>
        <button className="button ghost" aria-pressed={focus?.manualDnd ?? false} disabled={dndPending || !focus}
          onClick={() => onDnd(!focus?.manualDnd)}><Moon />{focus?.manualDnd ? '关闭手动勿扰' : '开启手动勿扰'}</button>
      </div>
      <div className="privacy-badge"><ShieldCheck />
        <div><strong>隐私承诺</strong><p>不读窗口标题 · 进程名仅留内存 · 共享屏幕自动隐身使用 <code>WDA_EXCLUDEFROMCAPTURE</code></p>
          {focus && <p>当前捕获保护 · {focus.contentProtection ? '已启用' : '未启用'}</p>}
        </div>
      </div>
      {focus ? <>
        <dl className="focus-metrics">
          <div><dt>状态</dt><dd>{focusLabels[focus.state]}</dd></div>
          <div><dt>专注分数</dt><dd>{focus.score}</dd></div>
          <div><dt>前台类别</dt><dd>{categoryLabels[focus.category]}</dd></div>
        </dl>
        {Boolean(focus.reasons.length) && <p className="muted">{focus.reasons.join(' · ')}</p>}
        <h3>最近 10 分钟的判断</h3>
        {!recent.length && <p className="muted">这段时间没有状态记录。</p>}
        <ol className="decision-list">{recent.map((decision, index) => <li key={decision.ts + '-' + index}>
          <time dateTime={new Date(decision.ts).toISOString()}>{clock.format(decision.ts)}</time>
          <div className="stack"><div className="inline"><strong>{focusLabels[decision.state]}</strong>
            <span className="tag">{categoryLabels[decision.category]}</span><span className="muted">{decision.score} 分</span>
          </div><p>{decision.reason}</p></div>
        </li>)}</ol>
      </> : <p className="muted">当前没有可用的桌面感知数据。</p>}
    </section>
    <dialog ref={removeDialog} className="confirm-dialog" aria-labelledby="remove-server-heading">
      <div className="stack">
        <h2 id="remove-server-heading">删除 MCP 服务器？</h2>
        <p>将删除「{removing?.name}」的连接配置并移除它注册的工具。</p>
        <div className="inline">
          <form method="dialog"><button className="button ghost" autoFocus>取消</button></form>
          <button className="button danger" onClick={removeServer}>确认删除</button>
        </div>
      </div>
    </dialog>
  </section>;
}
