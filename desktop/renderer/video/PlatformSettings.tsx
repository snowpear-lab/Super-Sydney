import { useEffect, useState } from 'react';
import type { VideoPlatformConfigInput, VideoPlatformConfigView } from '../../shared';
import { ConfirmButton, Modal, readableError } from '../ui';

export type PlatformControls = {
  platforms: VideoPlatformConfigView[];
  managePlatforms: () => void;
};

const empty: VideoPlatformConfigInput = { label: '', home: '' };

export function PlatformSettings({ platforms, onChange, onClose }: {
  platforms: VideoPlatformConfigView[];
  onChange: (value: VideoPlatformConfigView | null, id: string) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState(empty);
  const [domains, setDomains] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [media, setMedia] = useState<VideoPlatformConfigView[]>([]);
  useEffect(() => {
    void window.sydney.listVideoPlatforms().then(setMedia).catch(reason => setError(readableError(reason)));
  }, []);
  const select = (id: string) => {
    const selected = platforms.find(item => item.id === id && !item.builtin);
    setForm(selected ? { ...selected, mediaHosts: undefined } : empty);
    const urls = [selected?.home, selected?.creator, selected?.upload];
    const inferred = urls.flatMap(url => url ? [new URL(url).hostname] : []);
    setDomains(selected?.hosts.filter(host => !inferred.includes(host)).join(', ') ?? '');
    setError('');
  };
  const mediaHosts = form.mediaHosts ?? media.find(item => item.id === form.id)?.mediaHosts ?? [];
  const apply = async (remove = false) => {
    setError('');
    setSaving(true);
    try {
      if (remove && form.id) {
        await window.sydney.removeVideoPlatform(form.id);
        onChange(null, form.id);
      } else {
        const next = await window.sydney.saveVideoPlatform({
          ...form, hosts: domains.split(/[\s,，]+/).filter(Boolean)
        });
        onChange(next, next.id);
      }
      onClose();
    } catch (reason) {
      setError(readableError(reason));
    } finally {
      setSaving(false);
    }
  };

  return <Modal open onClose={onClose} title="视频平台管理" eyebrow="采集与分发共用" width={660}>
    <form className="video-platform-form" onSubmit={event => { event.preventDefault(); void apply(); }}>
      <label>选择操作
        <select className="input" disabled={saving} value={form.id ?? ''} onChange={event => select(event.target.value)}>
          <option value="">添加平台</option>
          {platforms.filter(item => !item.builtin).map(item => <option key={item.id} value={item.id}>编辑 · {item.label}</option>)}
        </select>
      </label>
      <label>平台名称
        <input className="input" required maxLength={40} value={form.label} onChange={event => setForm({ ...form, label: event.target.value })} />
      </label>
      <label>平台首页
        <input className="input" type="url" required placeholder="https://www.example.com/" value={form.home}
          onChange={event => setForm({ ...form, home: event.target.value })} />
        <small>可填写首页或视频页。使用关键词搜索时，页面需要有搜索框。</small>
      </label>
      <label>创作者中心（可选）
        <input className="input" type="url" placeholder="默认使用首页" value={form.creator ?? ''}
          onChange={event => setForm({ ...form, creator: event.target.value })} />
      </label>
      <label>视频发布页（可选）
        <input className="input" type="url" placeholder="默认使用创作者中心" value={form.upload ?? ''}
          onChange={event => setForm({ ...form, upload: event.target.value })} />
      </label>
      <label>额外允许的域名（可选）
        <input className="input" placeholder="media.example.com, login.example.com" value={domains}
          onChange={event => setDomains(event.target.value)} />
        <small>仅填写信任的域名，地址中已有的域名自动加入。自定义平台需手动上传和填写草稿。</small>
      </label>
      {mediaHosts.length > 0 && <div className="publisher-pack-actions" role="group" aria-label="已允许的媒体域名">
        <span>仅允许下载</span>
        {mediaHosts.map(host => <button key={host} type="button" className="button button-secondary button-small"
          disabled={saving} aria-label={`移除媒体域名 ${host}`}
          onClick={() => setForm({ ...form, mediaHosts: mediaHosts.filter(value => value !== host) })}>{host} ×</button>)}
      </div>}
      {form.id && <p className="site-privacy">修改或移除该平台会关闭它的网页，请先在平台保存草稿。已采集的记录会保留。</p>}
      {error && <p className="site-error" role="alert">{error}</p>}
      <div className="publisher-pack-actions">
        {form.id && <ConfirmButton key={form.id} className="button button-quiet" disabled={saving}
          armedLabel="确认移除？" onConfirm={() => void apply(true)}>移除平台</ConfirmButton>}
        <span className="flow-spacer" />
        <button type="button" className="button button-quiet" onClick={onClose}>取消</button>
        <button type="submit" className="button button-primary" disabled={saving}>{form.id ? '保存修改' : '添加平台'}</button>
      </div>
    </form>
  </Modal>;
}
