import type { AiRechargeForm, AiRechargeFormDraft, AiRechargeSubmission, AiRechargeTemplate } from '../shared.ts';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
let requestFetch: FetchLike = (input, init) => fetch(input, init);

export function useRechargeFetch(next: FetchLike): void {
  requestFetch = next;
}

export async function createRechargeForm(baseUrl: string, token: string, input: AiRechargeFormDraft): Promise<AiRechargeForm> {
  return toForm(await requestJson<RawForm>(baseUrl, token, '/intake/forms', { method: 'POST', body: JSON.stringify(input) }));
}

export async function updateRechargeForm(baseUrl: string, token: string, slug: string, input: AiRechargeFormDraft): Promise<AiRechargeForm> {
  const route = `/intake/forms/${encodeURIComponent(slug)}`;
  return toForm(await requestJson<RawForm>(baseUrl, token, route, { method: 'PUT', body: JSON.stringify(input) }));
}

export async function listRechargeForms(baseUrl: string, token: string): Promise<AiRechargeForm[]> {
  return (await requestJson<RawForm[]>(baseUrl, token, '/intake/forms')).map(toForm);
}

export async function listRechargeTemplates(baseUrl: string, token: string): Promise<AiRechargeTemplate[]> {
  const templates = await requestJson<AiRechargeTemplate[]>(baseUrl, token, '/intake/admin/templates', {}, []);
  return templates.map(template => ({ ...template, announcement: template.announcement ?? '', announcement_images: template.announcement_images ?? [] }));
}

export function saveRechargeTemplate(baseUrl: string, token: string, input: AiRechargeFormDraft, id?: number): Promise<AiRechargeTemplate> {
  const route = id === undefined ? '/intake/admin/templates' : `/intake/admin/templates/${id}`;
  return requestJson(baseUrl, token, route, { method: id === undefined ? 'POST' : 'PUT', body: JSON.stringify(input) });
}

export async function deleteRechargeTemplate(baseUrl: string, token: string, id: number): Promise<void> {
  await requestJson(baseUrl, token, `/intake/admin/templates/${id}`, { method: 'DELETE' });
}

export async function listRechargeSubmissions(baseUrl: string, token: string, slug: string): Promise<AiRechargeSubmission[]> {
  return (await requestJson<RawSubmission[]>(baseUrl, token, `/intake/forms/${encodeURIComponent(slug)}/submissions`)).map(toSubmission);
}

export async function updateRechargeSubmission(baseUrl: string, token: string, slug: string, id: number, answers: Record<string, string>): Promise<AiRechargeSubmission> {
  const route = `/intake/forms/${encodeURIComponent(slug)}/submissions/${id}`;
  return toSubmission(await requestJson<RawSubmission>(baseUrl, token, route, { method: 'PUT', body: JSON.stringify({ answers }) }));
}

function toSubmission(item: RawSubmission): AiRechargeSubmission {
  return {
    id: item.id,
    formSlug: item.form_slug,
    submittedAt: item.submitted_at,
    answers: item.answers,
    fieldLabels: item.field_labels ?? {}
  };
}

type RawForm = {
  id: number; slug: string; title: string; description: string; announcement?: string; announcement_images?: string[]; fields: AiRechargeFormDraft['fields'];
  created_at: string; submission_count: number; share_url: string;
};
type RawSubmission = { id: number; form_slug: string; submitted_at: string; answers: Record<string, string>; field_labels?: Record<string, string> };

function toForm(item: RawForm): AiRechargeForm {
  return {
    id: item.id,
    slug: item.slug,
    title: item.title,
    description: item.description,
    announcement: item.announcement ?? '',
    announcement_images: item.announcement_images ?? [],
    fields: item.fields,
    createdAt: item.created_at,
    submissionCount: item.submission_count,
    shareUrl: item.share_url
  };
}

export async function deleteRechargeForm(baseUrl: string, token: string, slug: string): Promise<void> {
  await requestJson<{ deleted: boolean }>(baseUrl, token, `/intake/forms/${encodeURIComponent(slug)}`, { method: 'DELETE' });
}

async function requestJson<T>(baseUrl: string, token: string, route: string, init: RequestInit = {}, notFound?: T): Promise<T> {
  const response = await requestFetch(`${baseUrl.replace(/\/+$/, '')}${route}`, {
    ...init,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers ?? {}) }
  });
  if (response.status === 404 && notFound !== undefined) return notFound;
  const text = await response.text();
  let payload: unknown = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  if (!response.ok) {
    const detail = payload && typeof payload === 'object' && 'detail' in payload ? String((payload as { detail?: unknown }).detail ?? '') : '';
    throw new Error(detail || `云端请求失败（${response.status}）`);
  }
  return payload as T;
}
