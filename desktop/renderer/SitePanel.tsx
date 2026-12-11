import { useCallback, useEffect, useRef, useState } from 'react';
import type { AiRechargeField, AiRechargeForm, AiRechargeFormDraft, AiRechargeRule, AiRechargeState, AiRechargeSubmission, AiRechargeTemplate, SiteEntry, SiteModuleState } from '../shared';
import { matchRechargeRules } from '../recharge-rule-match';
import { ConfirmButton, Icon, KeepAlive, Modal, readableError, useVisited, visibleStageBounds } from './ui';

/**
 * 变现 · 站点模块（AI 代充）。
 *
 * 页面本身不在这里渲染：主进程把每个站点挂在窗口上的 WebContentsView 里，
 * 这里只做三件事——管理站点列表、报出承载区域的位置、转发操作。
 *
 * 因为视图浮在页面之上而不是嵌在 DOM 里：.site-stage 里不放需要点击的内容；
 * 弹层打开时必须先把它摘下来，否则它会盖在弹层上面。
 */
export default function SitePanel({ overlay, notify }: { overlay: boolean; notify: (message: string) => void }) {
  const [state, setState] = useState<SiteModuleState | null>(null);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [editName, setEditName] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [manageSites, setManageSites] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'sites' | 'intake'>(() => localStorage.getItem('sydney:site-tab') === 'intake' ? 'intake' : 'sites');
  const visited = useVisited(tab);
  const [recharge, setRecharge] = useState<AiRechargeState | null>(null);
  const [rechargeError, setRechargeError] = useState('');
  const [apiBaseUrl, setApiBaseUrl] = useState('');
  const [apiToken, setApiToken] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);
  const [formDraft, setFormDraft] = useState(defaultFormDraft);
  const [editingSlug, setEditingSlug] = useState<string | null>(null);
  const [editingTemplateId, setEditingTemplateId] = useState<number | null>(null);
  const [savingForm, setSavingForm] = useState(false);
  const [selectedSubmission, setSelectedSubmission] = useState<AiRechargeSubmission | null>(null);
  const [orderSubmission, setOrderSubmission] = useState<AiRechargeSubmission | null>(null);
  const [automationBusy, setAutomationBusy] = useState(false);
  const [automationStatus, setAutomationStatus] = useState('');
  const [automationInstruction, setAutomationInstruction] = useState('');
  const [automationRequested, setAutomationRequested] = useState(false);
  const [rules, setRules] = useState<AiRechargeRule[]>([]);
  const [orderRule, setOrderRule] = useState<AiRechargeRule | null>(null);
  const automationRun = useRef(0);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const builderRef = useRef<HTMLFormElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const selectedForm = recharge?.forms.find(form => form.slug === selectedSlug) ?? null;
  const viewingSubmission = Boolean(selectedSubmission);

  const sites = state?.sites ?? [];
  const active = sites.find(site => site.id === state?.activeId) ?? null;
  const configured = Boolean(active);

  useEffect(() => { localStorage.setItem('sydney:site-tab', tab); }, [tab]);
  useEffect(() => { void window.sydney.getRechargeRules().then(setRules).catch(problem => setRechargeError(readableError(problem))); }, []);

  useEffect(() => {
    let alive = true;
    const pull = async () => {
      const next = await window.sydney.getSiteModule();
      if (alive) setState(next);
    };
    void pull();
    const off = window.sydney.onSiteModuleChanged(() => void pull());
    return () => { alive = false; off(); };
  }, []);

  useEffect(() => {
    let alive = true;
    const pull = async () => {
      try {
        const next = await window.sydney.getAiRechargeState();
        if (!alive) return;
        setRecharge(next);
        setApiBaseUrl(next.config.apiBaseUrl);
      } catch (problem) {
        if (alive) setRechargeError(readableError(problem));
      }
    };
    void pull();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (tab !== 'intake' || savingForm || savingConfig || viewingSubmission || !recharge?.config.apiBaseUrl || !recharge.config.tokenConfigured) return;
    let alive = true;
    const timer = window.setInterval(() => {
      void window.sydney.getAiRechargeState().then(next => { if (alive) setRecharge(next); }).catch(() => undefined);
    }, 15000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [tab, savingForm, savingConfig, viewingSubmission, recharge?.config.apiBaseUrl, recharge?.config.tokenConfigured]);

  useEffect(() => {
    if (tab !== 'sites' || !orderSubmission || !automationRequested || automationBusy || !state?.visible || overlay) return;
    const timer = window.setTimeout(() => { setAutomationRequested(false); void fillSubmission(); }, 100);
    return () => window.clearTimeout(timer);
  }, [tab, orderSubmission, automationRequested, automationBusy, state?.visible, overlay]);

  // 只在当前站点（或它的问题地址）变了之后回填输入框，不在每次状态刷新时覆盖正在输入的内容。
  useEffect(() => {
    setEditName(active?.name ?? '');
    setEditUrl(active?.url ?? '');
  }, [active?.id, active?.name, active?.url]);

  const readStage = useCallback(() => {
    return visibleStageBounds(stageRef.current);
  }, []);

  useEffect(() => {
    if (!configured || overlay || tab !== 'sites') {
      void window.sydney.closeSiteModule();
      return;
    }
    void window.sydney.openSiteModule();
    const report = () => {
      const stage = stageRef.current;
      if (stage) {
        const scrollTop = stage.closest('.main-scroll')?.scrollTop ?? 0;
        const stageTop = stage.getBoundingClientRect().top + scrollTop;
        const height = Math.max(320, Math.floor(window.innerHeight - stageTop - 16));
        if (stage.style.height !== `${height}px`) stage.style.height = `${height}px`;
      }
      void window.sydney.setSiteModuleBounds(readStage());
    };
    report();
    const observer = new ResizeObserver(report);
    if (stageRef.current) observer.observe(stageRef.current);
    if (panelRef.current) observer.observe(panelRef.current);
    window.addEventListener('resize', report);
    // 捕获阶段监听：真正滚动的是外层容器，不是 window 本身。
    window.addEventListener('scroll', report, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', report);
      window.removeEventListener('scroll', report, true);
      void window.sydney.closeSiteModule();
    };
  }, [configured, overlay, readStage, tab]);

  const apply = (next: SiteModuleState) => { setState(next); setError(''); };
  const failed = (problem: unknown) => setError(readableError(problem));

  /** 保存整份列表：主进程负责校验、落盘，并把删掉的站点从会话里清掉。 */
  const save = async (next: SiteEntry[], activateId?: string) => {
    try {
      apply(await window.sydney.saveSiteModule(next, activateId ?? null));
      return true;
    } catch (problem) {
      failed(problem);
      return false;
    }
  };

  const addSite = async (event: React.FormEvent) => {
    event.preventDefault();
    const entry: SiteEntry = { id: newId(), name: newName.trim(), url: newUrl };
    if (await save([...sites, entry], entry.id)) {
      setNewName('');
      setNewUrl('');
      notify('站点已添加');
    }
  };

  const saveActive = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!active) return;
    const next = sites.map(site => (site.id === active.id ? { ...site, name: editName, url: editUrl } : site));
    if (await save(next)) notify('站点已保存');
  };

  const activate = async (id: string) => {
    try {
      apply(await window.sydney.activateSiteModule(id));
    } catch (problem) {
      failed(problem);
    }
  };

  const go = (action: 'back' | 'reload' | 'home') => {
    void window.sydney.siteModuleGo(action).then(apply).catch(failed);
  };

  const refreshRecharge = async () => {
    try {
      setRecharge(await window.sydney.getAiRechargeState());
      setRechargeError('');
    } catch (problem) {
      setRechargeError(readableError(problem));
    }
  };

  const saveRechargeConfig = async (event: React.FormEvent) => {
    event.preventDefault();
    setSavingConfig(true);
    setRechargeError('');
    try {
      const next = await window.sydney.saveAiRechargeConfig({ apiBaseUrl, token: apiToken });
      if (next.config.apiBaseUrl !== recharge?.config.apiBaseUrl) {
        setSelectedSlug(null);
        setSelectedSubmission(null);
        resetBuilder();
      }
      setRecharge(next);
      setApiBaseUrl(next.config.apiBaseUrl);
      setApiToken('');
      notify('云端配置已保存');
    } catch (problem) {
      setRechargeError(readableError(problem));
    } finally {
      setSavingConfig(false);
    }
  };

  const resetBuilder = () => {
    setEditingSlug(null);
    setEditingTemplateId(null);
    setFormDraft(defaultFormDraft());
  };

  const editForm = (form: AiRechargeForm) => {
    setEditingSlug(form.slug);
    setEditingTemplateId(null);
    setSelectedSlug(form.slug);
    setFormDraft({ title: form.title, description: form.description, announcement: form.announcement, announcement_images: [...form.announcement_images], fields: form.fields });
    setRechargeError('');
    builderRef.current?.querySelector('input')?.focus();
  };

  const normalizedDraft = () => ({
    title: formDraft.title.trim(),
    description: formDraft.description.trim(),
    announcement: formDraft.announcement.trim(),
    announcement_images: formDraft.announcement_images,
    fields: formDraft.fields.map(field => ({ ...field, label: field.label.trim(), options: field.options.map(option => option.trim()).filter(Boolean) }))
  });

  const loadTemplate = (template: AiRechargeTemplate) => {
    setEditingSlug(null);
    setEditingTemplateId(template.id);
    setFormDraft({ title: template.title, description: template.description, announcement: template.announcement, announcement_images: [...template.announcement_images], fields: template.fields.map(field => ({ ...field, options: [...field.options] })) });
    setRechargeError('');
    builderRef.current?.querySelector('input')?.focus();
  };

  const addAnnouncementImage = async () => {
    try {
      const image = await window.sydney.chooseAiRechargeAnnouncementImage();
      if (image) setFormDraft(current => ({ ...current, announcement_images: [...current.announcement_images, image].slice(0, 3) }));
    } catch (problem) {
      setRechargeError(readableError(problem));
    }
  };

  const saveTemplate = async (replace: boolean) => {
    if (savingForm || !builderRef.current?.reportValidity()) return;
    setSavingForm(true);
    setRechargeError('');
    try {
      const saved = await window.sydney.saveAiRechargeTemplate(normalizedDraft(), replace ? editingTemplateId ?? undefined : undefined);
      setRecharge(current => current && ({
        ...current,
        templates: [saved, ...current.templates.filter(template => template.id !== saved.id)]
      }));
      setEditingTemplateId(saved.id);
      notify(replace ? '模板已更新' : '模板已保存');
    } catch (problem) {
      setRechargeError(readableError(problem));
    } finally {
      setSavingForm(false);
    }
  };

  const removeTemplate = async (id: number) => {
    setSavingForm(true);
    try {
      await window.sydney.deleteAiRechargeTemplate(id);
      setRecharge(current => current && ({ ...current, templates: current.templates.filter(template => template.id !== id) }));
      if (editingTemplateId === id) setEditingTemplateId(null);
      notify('模板已删除');
    } catch (problem) {
      setRechargeError(readableError(problem));
    } finally {
      setSavingForm(false);
    }
  };

  const saveForm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (savingForm) return;
    setSavingForm(true);
    setRechargeError('');
    try {
      const draft = normalizedDraft();
      const saved = editingSlug
        ? await window.sydney.updateAiRechargeForm(editingSlug, draft)
        : await window.sydney.createAiRechargeForm(draft);
      setRecharge(current => current && ({
        ...current,
        forms: editingSlug ? current.forms.map(form => form.slug === saved.slug ? saved : form) : [saved, ...current.forms]
      }));
      setSelectedSlug(saved.slug);
      resetBuilder();
      notify(editingSlug ? '表单已保存，原链接已更新' : '分享表单已生成');
    } catch (problem) {
      setRechargeError(readableError(problem));
    } finally {
      setSavingForm(false);
    }
  };

  const saveSubmission = async (submission: AiRechargeSubmission, answers: Record<string, string>) => {
    const saved = await window.sydney.updateAiRechargeSubmission(submission.formSlug, submission.id, answers);
    setRecharge(current => current && ({
      ...current,
      submissions: current.submissions.map(item => item.id === saved.id && item.formSlug === saved.formSlug ? saved : item)
    }));
    setSelectedSubmission(saved);
    notify('提交记录已保存');
  };

  const closeSubmission = useCallback(() => setSelectedSubmission(null), []);

  const openSubmissionSite = async (siteId: string, submission: AiRechargeSubmission) => {
    try {
      const matched = matchRechargeRules(rules, submission);
      if (matched.length > 1) throw new Error('该提交匹配了多条商品规则，请在商品规则中删除或调整重复规则后重试');
      const rule = matched[0] ?? null;
      const targetSite = rule?.siteId ?? siteId;
      const target = sites.find(site => site.id === targetSite);
      if (!target) throw new Error('商品规则对应的站点已移除，请修改规则');
      if (rule && new URL(rule.productUrl).hostname !== new URL(target.url).hostname) throw new Error('商品规则链接不属于对应站点，请修改规则');
      apply(await window.sydney.activateSiteModule(targetSite));
      setOrderSubmission(submission);
      setOrderRule(rule);
      setAutomationStatus('');
      setAutomationRequested(true);
      setSelectedSubmission(null);
      setTab('sites');
    } catch (problem) {
      setRechargeError(readableError(problem));
    }
  };

  const stopAutomation = () => {
    automationRun.current += 1;
    void window.sydney.stopSiteAutomation();
    setAutomationBusy(false);
    setAutomationStatus('已停止智能填写');
  };

  const fillSubmission = async () => {
    if (!orderSubmission || automationBusy) return;
    const task = `根据客户提交的信息，在当前代充站点查找对应商品：提取客户提供的产品名称、套餐和时长，使用页面上的搜索或商品分类查找，并核对商品名称和规格。只选择与客户要求明确匹配的商品；如果信息不足、存在多个可能的商品或找不到匹配项，停止并说明，不要猜测。进入对应商品页面后，根据字段名称填写客户信息；无法确定字段时停止并说明。填写完成后停在提交订单前，不要点击下单或支付。${orderRule ? `已配置商品规则，必须核对商品名称：${orderRule.productName}；规格：${orderRule.specification || '按客户信息核对'}。` : ''}客户信息：${JSON.stringify(orderSubmission.answers)}。字段名称：${JSON.stringify(orderSubmission.fieldLabels)}。补充要求：${automationInstruction}`;
    if (task.length > 4000) {
      setAutomationStatus('提交信息过长，无法一次发送给内容模型，请先精简信息。');
      return;
    }
    const run = ++automationRun.current;
    const history: string[] = [];
    setAutomationBusy(true);
    setAutomationStatus('正在识别页面…');
    try {
      if (orderRule) {
        setAutomationStatus('匹配到商品规则，正在打开商品页面…');
        await window.sydney.navigateSiteProduct(orderRule.productUrl);
        if (run !== automationRun.current) return;
      }
      for (let step = 0; step < 20 && run === automationRun.current; step += 1) {
        const result = await window.sydney.siteAutomationStep(task, history);
        if (run !== automationRun.current) return;
        history.push(result.message);
        setAutomationStatus(result.message);
        if (result.done) return;
      }
      if (run === automationRun.current) setAutomationStatus('已达到本次操作步数上限，请检查页面后继续。');
    } catch (problem) {
      if (run === automationRun.current) setAutomationStatus(readableError(problem));
    } finally {
      if (run === automationRun.current) setAutomationBusy(false);
    }
  };

  const copyShareUrl = async (url: string, message = '分享链接已复制') => {
    try {
      await navigator.clipboard.writeText(url);
      notify(message);
    } catch (problem) {
      setRechargeError(readableError(problem));
    }
  };

  const removeForm = async (form: AiRechargeForm) => {
    try {
      setRecharge(await window.sydney.deleteAiRechargeForm(form.slug));
      if (selectedSlug === form.slug) setSelectedSlug(null);
      if (editingSlug === form.slug) resetBuilder();
      notify('表单已删除');
    } catch (problem) {
      setRechargeError(readableError(problem));
    }
  };

  return <section className="site-panel" ref={panelRef} aria-label="AI 代充">
    <div className="site-module-tabs" role="tablist" aria-label="AI 代充功能">
      <button type="button" className={`site-module-tab ${tab === 'sites' ? 'is-active' : ''}`} role="tab" aria-selected={tab === 'sites'} onClick={() => setTab('sites')}><Icon name="card" size={15} />代充站点</button>
      <button type="button" className={`site-module-tab ${tab === 'intake' ? 'is-active' : ''}`} role="tab" aria-selected={tab === 'intake'} onClick={() => setTab('intake')}><Icon name="plus" size={15} />信息收集</button>
    </div>
    {visited.includes('intake') && <KeepAlive show={tab === 'intake'}><RechargeIntakePanel
      state={recharge}
      error={rechargeError}
      apiBaseUrl={apiBaseUrl}
      apiToken={apiToken}
      savingConfig={savingConfig}
      formDraft={formDraft}
      savingForm={savingForm}
      editingSlug={editingSlug}
      editingTemplateId={editingTemplateId}
      builderRef={builderRef}
      selectedForm={selectedForm}
      selectedSubmission={selectedSubmission}
      onApiBaseUrl={setApiBaseUrl}
      onApiToken={setApiToken}
      onSaveConfig={saveRechargeConfig}
      onRefresh={() => void refreshRecharge()}
      onFormDraft={setFormDraft}
      onSaveForm={saveForm}
      onEditForm={editForm}
      onCancelEdit={resetBuilder}
      onAddAnnouncementImage={addAnnouncementImage}
      onLoadTemplate={loadTemplate}
      onSaveTemplate={saveTemplate}
      onRemoveTemplate={removeTemplate}
      onCopy={url => void copyShareUrl(url)}
      onSelectForm={form => setSelectedSlug(form.slug)}
      onSelectSubmission={setSelectedSubmission}
      onRemoveForm={form => void removeForm(form)}
      onCloseSubmission={closeSubmission}
      onSaveSubmission={saveSubmission}
      sites={sites}
      activeSiteId={state?.activeId ?? ''}
      onOpenSubmissionSite={openSubmissionSite}
      rules={rules}
      onSaveRules={async next => { const saved = await window.sydney.saveRechargeRules(next); setRules(saved); }}
    /></KeepAlive>}
    {visited.includes('sites') && <KeepAlive show={tab === 'sites'}>
    {active && <div className="site-bar">
      <div className="site-selector">
        <label htmlFor="site-switch">站点</label>
        <select id="site-switch" className="site-switch" value={state?.activeId ?? ''} onChange={event => void activate(event.target.value)}>
          {sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
        </select>
      </div>
      <div className="site-actions">
          <button className="button button-quiet button-small" type="button" onClick={() => go('back')} disabled={!state?.canGoBack}><Icon name="undo" size={14} />后退</button>
          <button className="button button-quiet button-small" type="button" onClick={() => go('reload')}><Icon name="refresh" size={14} />刷新</button>
          <button className="button button-quiet button-small" type="button" onClick={() => go('home')}><Icon name="link" size={14} />站点首页</button>
          <button className="button button-quiet button-small" type="button" onClick={() => void window.sydney.openSiteModuleInBrowser()}><Icon name="window" size={14} />浏览器打开</button>
        <button className="button button-secondary button-small" type="button" aria-expanded={manageSites} aria-controls="site-management" onClick={() => setManageSites(!manageSites)}>
          {manageSites ? '收起站点管理' : '站点管理'}
        </button>
      </div>
    </div>}
    {(manageSites || !active) && <div id="site-management" className="site-management">
    <form className="site-add-bar" onSubmit={addSite}>
      <span className="site-add-label">添加站点</span>
      <input className="input site-add-name" value={newName} onChange={event => setNewName(event.target.value)} placeholder="名称（留空按域名）" aria-label="新站点名称" />
      <input className="input site-add-url" value={newUrl} onChange={event => setNewUrl(event.target.value)} placeholder="https://…" aria-label="新站点地址" />
      <button className="button button-secondary button-small" type="submit"><Icon name="plus" size={14} />添加</button>
    </form>
    {active && <div className="site-bar">
      <form className="site-address" onSubmit={saveActive}>
        <label htmlFor="site-name">名称</label>
        <input id="site-name" className="input site-name-input" value={editName} onChange={event => setEditName(event.target.value)} />
        <label htmlFor="site-url">地址</label>
        <input id="site-url" className="input" value={editUrl} onChange={event => setEditUrl(event.target.value)} />
        <button className="button button-secondary button-small" type="submit">保存</button>
        <ConfirmButton className="button button-danger-quiet button-small" armedLabel="确认移除" title="把这个站点从列表里移除" onConfirm={() => void save(sites.filter(item => item.id !== active.id))}>
          <Icon name="trash" size={14} />移除站点
        </ConfirmButton>
      </form>
    </div>}
    </div>}
    {(error || state?.error) && <p className="site-error" role="alert"><Icon name="alert" size={14} /><span>{error || state?.error}</span></p>}
    {orderSubmission && <div className="panel">
      <header className="panel-head"><div><h2>当前提交 #{orderSubmission.id}</h2><p>智能填写会将客户信息和当前页面内容发送给设置中的内容模型，查找匹配的商品并填写信息。</p></div><button type="button" className="button button-quiet button-small" onClick={() => { if (automationBusy) stopAutomation(); setOrderSubmission(null); }}>收起</button></header>
      <div className="panel-body">
        <label className="field"><span>填写要求（选填）</span><input className="input" value={automationInstruction} maxLength={500} disabled={automationBusy} onChange={event => setAutomationInstruction(event.target.value)} placeholder="例如：选择月付套餐" /></label>
        <div className="recharge-form-actions">
          {automationBusy ? <button type="button" className="button button-secondary" onClick={stopAutomation}>停止填写</button> : <button type="button" className="button button-primary" onClick={() => void fillSubmission()}>AI 智能填写</button>}
          {automationStatus && <span role="status">{automationStatus}</span>}
        </div>
        {Object.entries(orderSubmission.answers).map(([key, value]) => <div className="recharge-detail-item" key={key}>
          <span>{orderSubmission.fieldLabels[key] || key}</span>
          <p>{value || '未填写'} {value && <button type="button" className="button button-quiet button-small" onClick={() => void copyShareUrl(value, '信息已复制')}>复制</button>}</p>
        </div>)}
      </div>
    </div>}
    {active && <p className="site-meta">
      <span>当前页面</span>
      <strong>{state?.title || state?.currentUrl || '正在打开…'}</strong>
      {state?.loading && <span>载入中…</span>}
      {overlay && <span>弹层打开时先收起站点视图</span>}
    </p>}
    <div className="site-stage" ref={stageRef}>
      {active
        ? <p className="site-stage-hint">{state?.loading ? '正在打开站点…' : '站点视图正在接管这块区域'}</p>
        : <div className="site-empty">
          <span className="site-empty-mark" aria-hidden="true"><Icon name="card" size={22} /></span>
          <strong>还没有站点</strong>
          <p>在站点管理中填上站点名称与地址，逐个添加。每个站点会以独立会话嵌在这里，登录态只存在这个模块里，不写进应用的数据库。</p>
          <ul className="site-notes">
            <li>同一时刻只显示一个站点：用上面那个下拉框切换，已经打开过的站点切回来是原样，不重新加载。</li>
            <li>站点是第三方页面：它自己打开的支付页、客服链接会交给系统浏览器处理。</li>
            <li>登录态留在站点会话里；使用智能填写时，应用会读取和操作当前站点页面。</li>
          </ul>
        </div>}
    </div>
    <p className="site-privacy">站点内容由第三方提供，应用只负责给它让出这块位置，订单与账号问题以站点为准。</p>
    </KeepAlive>}
  </section>;
}

/** 站点的 id 只是列表里的身份，界面生成即可；crypto.randomUUID 在 file:// 下也可用，兜底只是保险。 */
function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `site-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function defaultFormDraft(): AiRechargeFormDraft {
  return {
    title: 'AI 代充信息登记',
    description: '请填写需要代充的信息，提交后我们会按表单内容处理。',
    announcement: '',
    announcement_images: [],
    fields: [
      { id: 'contact', label: '称呼或联系方式', type: 'text', required: true, options: [] },
      { id: 'platform', label: '需要充值的平台或产品', type: 'text', required: true, options: [] },
      { id: 'account', label: '账号、链接或订单信息', type: 'textarea', required: true, options: [] },
      { id: 'note', label: '补充说明', type: 'textarea', required: false, options: [] }
    ]
  };
}

function newField(): AiRechargeField {
  return { id: `field_${newId()}`, label: '新字段', type: 'text', required: false, options: [] };
}

function RechargeIntakePanel(props: {
  state: AiRechargeState | null;
  error: string;
  apiBaseUrl: string;
  apiToken: string;
  savingConfig: boolean;
  formDraft: AiRechargeFormDraft;
  savingForm: boolean;
  editingSlug: string | null;
  editingTemplateId: number | null;
  builderRef: React.RefObject<HTMLFormElement | null>;
  selectedForm: AiRechargeForm | null;
  selectedSubmission: AiRechargeSubmission | null;
  onApiBaseUrl: (value: string) => void;
  onApiToken: (value: string) => void;
  onSaveConfig: (event: React.FormEvent) => void;
  onRefresh: () => void;
  onFormDraft: (next: AiRechargeFormDraft) => void;
  onSaveForm: (event: React.FormEvent) => void;
  onEditForm: (form: AiRechargeForm) => void;
  onCancelEdit: () => void;
  onAddAnnouncementImage: () => void;
  onLoadTemplate: (template: AiRechargeTemplate) => void;
  onSaveTemplate: (replace: boolean) => void;
  onRemoveTemplate: (id: number) => void;
  onCopy: (url: string) => void;
  onSelectForm: (form: AiRechargeForm) => void;
  onSelectSubmission: (submission: AiRechargeSubmission) => void;
  onRemoveForm: (form: AiRechargeForm) => void;
  onCloseSubmission: () => void;
  onSaveSubmission: (submission: AiRechargeSubmission, answers: Record<string, string>) => Promise<void>;
  sites: SiteEntry[];
  activeSiteId: string;
  onOpenSubmissionSite: (siteId: string, submission: AiRechargeSubmission) => Promise<void>;
  rules: AiRechargeRule[];
  onSaveRules: (rules: AiRechargeRule[]) => Promise<void>;
}) {
  const { state, formDraft } = props;
  const busy = props.savingForm || props.savingConfig;
  return <div className="recharge-intake">
    <form className="recharge-config" onSubmit={props.onSaveConfig}>
      <div className="recharge-config-copy">
        <strong>连接你的云端表单</strong>
        <p>填写部署好的 Sydney Cloud 地址和管理令牌。令牌只保存在本机安全存储，不会出现在分享链接里。</p>
      </div>
      <label>云端地址<input className="input" value={props.apiBaseUrl} onChange={event => props.onApiBaseUrl(event.target.value)} placeholder="https://your-domain.example" /></label>
      <label>管理令牌<input className="input" type="password" value={props.apiToken} onChange={event => props.onApiToken(event.target.value)} placeholder={state?.config.tokenMasked || 'SYDNEY_CLOUD_TOKEN'} /></label>
      <button className="button button-secondary button-small" type="submit" disabled={busy}>{props.savingConfig ? '保存中…' : '保存连接'}</button>
    </form>
    {props.error && <p className="site-error" role="alert"><Icon name="alert" size={14} />{props.error}</p>}
    {state?.config.apiBaseUrl && !state.config.tokenConfigured && <p className="site-error"><Icon name="alert" size={14} />还没有管理令牌，保存后才能创建和读取提交记录。</p>}
    <div className="recharge-intake-grid">
      <form className="panel recharge-builder" ref={props.builderRef} onSubmit={props.onSaveForm}>
        <header className="panel-head"><div><h2>{props.editingSlug ? '编辑分享表单' : props.editingTemplateId ? '使用表单模板' : '新建分享表单'}</h2><p>{props.editingSlug ? '保存后，打开原链接就会看到更新后的表单。' : '设置客户填写的内容，保存为模板或生成链接。'}</p></div></header>
        <fieldset className="panel-body recharge-builder-fields" disabled={busy} aria-label="表单设置">
          <label className="field"><span>表单名称</span><input className="input" required maxLength={120} value={formDraft.title} onChange={event => props.onFormDraft({ ...formDraft, title: event.target.value })} /></label>
          <label className="field"><span>填写说明</span><textarea className="input" maxLength={1000} value={formDraft.description} onChange={event => props.onFormDraft({ ...formDraft, description: event.target.value })} /></label>
          <label className="field"><span>公告（选填）</span><textarea className="input" maxLength={4000} placeholder="填写客户打开表单时需要看到的公告" value={formDraft.announcement} onChange={event => props.onFormDraft({ ...formDraft, announcement: event.target.value })} /></label>
          <div className="recharge-announcement-images">
            <div className="recharge-fields-head"><strong>公告图片（最多 3 张）</strong><button type="button" className="button button-quiet button-small" disabled={formDraft.announcement_images.length >= 3} onClick={props.onAddAnnouncementImage}><Icon name="plus" size={14} />添加图片</button></div>
            {formDraft.announcement_images.length > 0 && <div className="recharge-announcement-previews">{formDraft.announcement_images.map((image, index) => <div className="recharge-announcement-preview" key={`${index}-${image.length}`}><img src={image} alt={`公告图片 ${index + 1}`} /><button type="button" className="button button-quiet button-small" onClick={() => props.onFormDraft({ ...formDraft, announcement_images: formDraft.announcement_images.filter((_item, itemIndex) => itemIndex !== index) })}>删除图片 {index + 1}</button></div>)}</div>}
          </div>
          <div className="recharge-fields">
            <div className="recharge-fields-head"><strong>字段</strong><button type="button" className="button button-quiet button-small" disabled={formDraft.fields.length >= 20} onClick={() => props.onFormDraft({ ...formDraft, fields: [...formDraft.fields, newField()] })}><Icon name="plus" size={14} />添加字段</button></div>
            {formDraft.fields.map((field, index) => <div className="recharge-field-row" key={field.id}>
              <input className="input" required maxLength={80} value={field.label} aria-label={`字段 ${index + 1} 名称`} onChange={event => updateField(props, formDraft, index, { label: event.target.value })} />
              <select className="site-switch" value={field.type} aria-label={`字段 ${index + 1} 类型`} onChange={event => updateField(props, formDraft, index, { type: event.target.value as AiRechargeField['type'] })}>
                <option value="text">单行文字</option><option value="textarea">多行文字</option><option value="email">邮箱</option><option value="phone">手机号</option><option value="select">下拉选项</option>
              </select>
              <label className="recharge-required"><input type="checkbox" checked={field.required} onChange={event => updateField(props, formDraft, index, { required: event.target.checked })} />必填</label>
              <button type="button" className="icon-button" title="删除字段" aria-label={`删除字段 ${field.label}`} disabled={formDraft.fields.length === 1} onClick={() => props.onFormDraft({ ...formDraft, fields: formDraft.fields.filter(item => item.id !== field.id) })}><Icon name="trash" size={14} /></button>
              {field.type === 'select' && <input className="input recharge-options" required aria-label={`字段 ${index + 1} 的选项`} value={field.options.join('，')} placeholder="选项用逗号分隔" onChange={event => updateField(props, formDraft, index, { options: event.target.value.split(/[,，]/) })} />}
            </div>)}
          </div>
          <div className="recharge-form-actions">
            <button className="button button-primary" type="submit" disabled={!state?.config.apiBaseUrl || !state.config.tokenConfigured}>{props.savingForm ? '保存中…' : props.editingSlug ? '保存表单' : '生成分享链接'}</button>
            <button className="button button-secondary" type="button" disabled={!state?.config.apiBaseUrl || !state.config.tokenConfigured} onClick={() => props.onSaveTemplate(false)}>保存为新模板</button>
            {props.editingTemplateId && <button className="button button-secondary" type="button" onClick={() => props.onSaveTemplate(true)}>更新模板</button>}
            {(props.editingSlug || props.editingTemplateId) && <button className="button button-quiet" type="button" onClick={props.onCancelEdit}>取消编辑</button>}
          </div>
        </fieldset>
      </form>
      <div className="recharge-side">
      <div className="panel recharge-forms">
        <header className="panel-head"><div><h2>表单模板</h2><p>保存常用字段，套用后可调整并生成新链接。</p></div></header>
        <div className="panel-body">
          {!state?.templates.length ? <div className="recharge-empty"><strong>还没有模板</strong><p>设置好表单后，点击「保存为新模板」。</p></div> : state.templates.map(template => <div className="recharge-template-row" key={template.id}>
            <button type="button" className="recharge-form-main" disabled={busy || Boolean(props.editingSlug) || Boolean(props.editingTemplateId)} onClick={() => props.onLoadTemplate(template)}><strong>{template.title}</strong><span>{template.fields.length} 个字段</span></button>
            <button type="button" className="button button-quiet button-small" disabled={busy || Boolean(props.editingSlug) || Boolean(props.editingTemplateId)} onClick={() => props.onLoadTemplate(template)}>使用</button>
            <ConfirmButton className="icon-button" disabled={busy || props.editingTemplateId === template.id} armedLabel="确认" title="删除模板" onConfirm={() => props.onRemoveTemplate(template.id)}><Icon name="trash" size={14} /></ConfirmButton>
          </div>)}
        </div>
      </div>
      <div className="panel recharge-forms">
        <header className="panel-head"><div><h2>已生成的表单</h2><p>选择一张表单，查看提交记录。</p></div><button type="button" className="button button-quiet button-small" disabled={busy} onClick={props.onRefresh}><Icon name="refresh" size={14} />刷新</button></header>
        <div className="panel-body">
          {!state?.forms.length ? <div className="recharge-empty"><Icon name="link" size={22} /><strong>还没有分享表单</strong><p>先保存云端连接，再生成一张表单。</p></div> : state.forms.map(form => <div className={`recharge-form-row ${props.selectedForm?.slug === form.slug ? 'is-selected' : ''}`} key={form.slug}>
            <button type="button" className="recharge-form-main" onClick={() => props.onSelectForm(form)}><strong>{form.title}</strong><span>{form.submissionCount} 条提交 · {formatDate(form.createdAt)}</span></button>
            <button type="button" className="button button-quiet button-small" disabled={busy || Boolean(props.editingSlug)} onClick={() => props.onEditForm(form)}>编辑</button>
            <button type="button" className="icon-button" disabled={busy || props.editingSlug === form.slug} title="复制分享链接" aria-label="复制分享链接" onClick={() => props.onCopy(form.shareUrl)}><Icon name="link" size={14} /></button>
            <ConfirmButton className="icon-button" disabled={busy || props.editingSlug === form.slug} armedLabel="确认" title="删除表单" onConfirm={() => props.onRemoveForm(form)}><Icon name="trash" size={14} /></ConfirmButton>
            {props.selectedForm?.slug === form.slug && <div className="recharge-share"><input className="input" aria-label="分享链接" readOnly value={form.shareUrl} /><button type="button" className="button button-secondary button-small" disabled={busy || props.editingSlug === form.slug} onClick={() => props.onCopy(form.shareUrl)}>复制链接</button></div>}
          </div>)}
        </div>
      </div>
      </div>
    </div>
    {props.selectedForm && <div className="panel recharge-submissions">
      <header className="panel-head"><div><h2>{props.selectedForm.title} · 提交记录</h2><p>点击一条记录查看完整信息。</p></div></header>
      <div className="panel-body">
        {(state?.submissions.filter(item => item.formSlug === props.selectedForm?.slug) ?? []).map(submission => {
          const email = submissionEmail(submission, props.selectedForm);
          return <div className="recharge-submission-row" key={submission.id}>
            <button type="button" className="recharge-submission-main" onClick={() => props.onSelectSubmission(submission)}>
              <span><strong title={email || undefined}>{email || `提交 #${submission.id}`}</strong><small>{formatDate(submission.submittedAt)}</small></span>
              <span>{Object.values(submission.answers).find(value => value.trim() && (!email || !value.includes(email))) || (email ? `提交 #${submission.id}` : '未填写摘要')}</span>
            </button>
            {props.sites.length > 0 && <button type="button" className="button button-primary button-small recharge-submission-action" onClick={() => void props.onOpenSubmissionSite(props.activeSiteId || props.sites[0].id, submission)}>AI 自动选品并填写</button>}
            <Icon name="arrowRight" size={15} />
          </div>;
        })}
        {!state?.submissions.some(item => item.formSlug === props.selectedForm?.slug) && <div className="recharge-empty"><Icon name="inbox" size={22} /><strong>还没有提交</strong><p>把上面的链接发给对方，提交后这里会自动出现。</p></div>}
      </div>
    </div>}
    {props.selectedForm && <RechargeRules form={props.selectedForm} sites={props.sites} rules={props.rules} onSave={props.onSaveRules} />}
    {props.selectedSubmission && props.selectedForm && <RechargeSubmissionDetail
      key={`${props.selectedSubmission.formSlug}:${props.selectedSubmission.id}`}
      submission={props.selectedSubmission}
      form={props.selectedForm}
      onClose={props.onCloseSubmission}
      onSave={props.onSaveSubmission}
      sites={props.sites}
      activeSiteId={props.activeSiteId}
      onOpenSite={props.onOpenSubmissionSite}
    />}
  </div>;
}

function RechargeRules({ form, sites, rules, onSave }: { form: AiRechargeForm; sites: SiteEntry[]; rules: AiRechargeRule[]; onSave: (rules: AiRechargeRule[]) => Promise<void> }) {
  const [draft, setDraft] = useState<AiRechargeRule>(() => ({ id: newId(), formSlug: form.slug, siteId: sites[0]?.id ?? '', fieldId: form.fields[0]?.id ?? '', answer: '', productName: '', specification: '', productUrl: '' }));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDraft({ id: newId(), formSlug: form.slug, siteId: sites[0]?.id ?? '', fieldId: form.fields[0]?.id ?? '', answer: '', productName: '', specification: '', productUrl: '' }); setError(''); }, [form.slug]);
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const site = sites.find(item => item.id === draft.siteId);
      if (!site || new URL(draft.productUrl).hostname !== new URL(site.url).hostname) throw new Error('商品链接必须属于所选站点');
      await onSave([...rules.filter(item => item.id !== draft.id), draft]);
      setDraft({ ...draft, id: newId(), answer: '', productName: '', specification: '', productUrl: '' });
    } catch (problem) { setError(readableError(problem)); } finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    setBusy(true);
    try { await onSave(rules.filter(rule => rule.id !== id)); } catch (problem) { setError(readableError(problem)); } finally { setBusy(false); }
  };
  return <div className="panel recharge-forms">
    <header className="panel-head"><div><h2>商品规则</h2><p>按客户填写的字段精确匹配，命中后直接打开对应商品。规则只保存在本机。</p></div></header>
    <div className="panel-body">
      {rules.filter(rule => rule.formSlug === form.slug).map(rule => <div className="recharge-template-row" key={rule.id}>
        <span className="recharge-form-main"><strong>{rule.productName}{rule.specification ? ` · ${rule.specification}` : ''}</strong><span>{form.fields.find(field => field.id === rule.fieldId)?.label || rule.fieldId} = {rule.answer} · {sites.find(site => site.id === rule.siteId)?.name || '站点已移除'}</span></span>
        <button type="button" className="button button-quiet button-small" onClick={() => setDraft(rule)}>编辑</button>
        <ConfirmButton className="icon-button" title="删除规则" armedLabel="确认" disabled={busy} onConfirm={() => void remove(rule.id)}><Icon name="trash" size={14} /></ConfirmButton>
      </div>)}
      <form className="recharge-rule-form" onSubmit={event => void save(event)}>
        <label className="field"><span>匹配字段</span><select className="input" required value={draft.fieldId} onChange={event => setDraft({ ...draft, fieldId: event.target.value })}>{form.fields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}</select></label>
        <label className="field"><span>客户填写的值</span><input className="input" required value={draft.answer} onChange={event => setDraft({ ...draft, answer: event.target.value })} placeholder="例如 ChatGPT 月付" /></label>
        <label className="field"><span>代充站点</span><select className="input" required value={draft.siteId} onChange={event => setDraft({ ...draft, siteId: event.target.value })}><option value="">选择站点</option>{sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
        <label className="field"><span>商品名称</span><input className="input" required value={draft.productName} onChange={event => setDraft({ ...draft, productName: event.target.value })} /></label>
        <label className="field"><span>套餐和时长（选填）</span><input className="input" value={draft.specification} onChange={event => setDraft({ ...draft, specification: event.target.value })} /></label>
        <label className="field"><span>商品页面链接</span><input className="input" type="url" required value={draft.productUrl} onChange={event => setDraft({ ...draft, productUrl: event.target.value })} placeholder="https://…" /></label>
        {error && <p className="site-error" role="alert">{error}</p>}
        <div className="recharge-form-actions"><button className="button button-secondary button-small" disabled={busy} type="submit">保存商品规则</button>{rules.some(rule => rule.id === draft.id) && <button type="button" className="button button-quiet button-small" onClick={() => setDraft({ ...draft, id: newId(), answer: '', productName: '', specification: '', productUrl: '' })}>取消编辑</button>}</div>
      </form>
    </div>
  </div>;
}

function RechargeSubmissionDetail({ submission, form, onClose, onSave, sites, activeSiteId, onOpenSite }: {
  submission: AiRechargeSubmission;
  form: AiRechargeForm;
  onClose: () => void;
  onSave: (submission: AiRechargeSubmission, answers: Record<string, string>) => Promise<void>;
  sites: SiteEntry[];
  activeSiteId: string;
  onOpenSite: (siteId: string, submission: AiRechargeSubmission) => Promise<void>;
}) {
  const [answers, setAnswers] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [siteId, setSiteId] = useState(activeSiteId);
  const close = useCallback(() => { if (!saving) onClose(); }, [onClose, saving]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!answers || saving) return;
    setSaving(true);
    setError('');
    try {
      await onSave(submission, answers);
      setAnswers(null);
    } catch (problem) {
      setError(readableError(problem));
    } finally {
      setSaving(false);
    }
  };

  return <Modal open onClose={close} title={submissionEmail(submission, form) || `提交 #${submission.id}`} width={620}>
    <form className="recharge-detail" onSubmit={save}>
      <p className="site-meta">提交于 {formatDate(submission.submittedAt)}</p>
      {Object.entries(submission.answers).map(([key, value]) => {
        const label = submission.fieldLabels[key] || form.fields.find(field => field.id === key)?.label || key;
        return answers
          ? <label className="recharge-detail-item" key={key}><span>{label}</span><textarea className="input" rows={2} maxLength={4000} disabled={saving} value={answers[key]} onChange={event => setAnswers({ ...answers, [key]: event.target.value })} /></label>
          : <div className="recharge-detail-item" key={key}><span>{label}</span><p>{value || '未填写'}</p></div>;
      })}
      {error && <p className="site-error" role="alert">{error}</p>}
      {answers ? <div className="recharge-form-actions">
        <button className="button button-primary" type="submit" disabled={saving}>{saving ? '保存中…' : '保存修改'}</button>
        <button className="button button-quiet" type="button" disabled={saving} onClick={() => { setAnswers(null); setError(''); }}>取消</button>
      </div> : <div className="recharge-form-actions">
        <button className="button button-secondary" type="button" onClick={() => setAnswers(submission.answers)}>编辑提交信息</button>
        {sites.length > 0 && <><label>选择代充站点 <select className="site-switch" value={siteId} onChange={event => setSiteId(event.target.value)}>
          {sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
        </select></label><button className="button button-primary" type="button" disabled={!siteId} onClick={() => void onOpenSite(siteId, submission)}>打开站点处理</button></>}
      </div>}
    </form>
  </Modal>;
}

function submissionEmail(submission: AiRechargeSubmission, form: AiRechargeForm | null): string {
  const entries = Object.entries(submission.answers);
  const isEmailField = (key: string) => {
    const field = form?.fields.find(item => item.id === key);
    return field?.type === 'email' || /邮箱|邮件|email|e-mail/i.test(submission.fieldLabels[key] || field?.label || key);
  };
  const candidates = [...entries.filter(([key]) => isEmailField(key)), ...entries.filter(([key]) => !isEmailField(key))];
  for (const [, value] of candidates) {
    const match = value.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+/i);
    if (match) return match[0];
  }
  return '';
}

function updateField(props: { onFormDraft: (next: AiRechargeFormDraft) => void }, draft: AiRechargeFormDraft, index: number, patch: Partial<AiRechargeField>): void {
  props.onFormDraft({ ...draft, fields: draft.fields.map((field, itemIndex) => itemIndex === index ? { ...field, ...patch } : field) });
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
