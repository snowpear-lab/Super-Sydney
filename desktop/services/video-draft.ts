import { isOpsStateLocked, type OpsTaskState, type VideoPublishMode, type VideoPublishPlatform, type VideoPublishProgress } from '../shared.ts';
import { contentHash } from './video-production.ts';

export function draftAction(mode: VideoPublishMode, state?: OpsTaskState): 'skip' | 'update' | 'upload' {
  if (mode === 'draft-update') return state === 'draft' ? 'update' : 'skip';
  if (mode === 'draft-force' && state === 'draft') return 'update';
  if (mode === 'draft-reupload') return state === 'draft' ? 'upload' : 'skip';
  return isOpsStateLocked(state) ? 'skip' : 'upload';
}

export function draftText(text: string): string {
  return text.replace(/[\u200b\ufeff]/g, '').replace(/\s+/g, ' ').trim();
}

export function draftBodyHash(body: string): string {
  return contentHash(draftText(body));
}

export type DraftFields = { title: string; body: string };

export function matchesDraft(fields: DraftFields, title: string, bodyHash?: string): boolean {
  return Boolean(title.trim()) && draftText(fields.title) === draftText(title)
    && (!bodyHash || draftBodyHash(fields.body) === bodyHash);
}

export function isDraftEditor(value: string, upload: string): boolean {
  try {
    const url = new URL(value);
    const creator = new URL(upload);
    if (url.origin !== creator.origin || url.username || url.password || url.pathname.startsWith('//')) return false;
    return url.pathname === creator.pathname || /\/(?:draft|publish|create|upload|edit)(?:\/|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

export function draftEditorUrl(value: string, upload: string): string {
  if (!isDraftEditor(value, upload)) return '';
  try {
    const url = new URL(value);
    const ids = [...url.searchParams].filter(([name]) => /^draft_?id$/i.test(name));
    if (url.hash || ids.length !== 1 || !/^[\w-]{1,128}$/.test(ids[0][1])) return '';
    url.search = '';
    url.searchParams.set(...ids[0]);
    return url.href;
  } catch {
    return '';
  }
}

export function checkDraftIdentity(
  fields: DraftFields | null,
  previous: { filledTitle: string; draft?: { bodyHash: string; url: string } },
  page: { url: string; upload: string; projectId: number; owner?: number }
): boolean {
  if (!fields || !isDraftEditor(page.url, page.upload)) return false;
  if (page.owner !== undefined && page.owner !== page.projectId) return false;
  const expected = draftEditorUrl(previous.draft?.url ?? '', page.upload);
  const actual = draftEditorUrl(page.url, page.upload);
  if (expected && actual && expected !== actual) return false;
  return matchesDraft(fields, previous.filledTitle, previous.draft?.bodyHash);
}

export function draftPlan(
  targets: VideoPublishPlatform[],
  mode: VideoPublishMode,
  tasks: ReadonlyArray<{ platform: VideoPublishPlatform; state: OpsTaskState }>
) {
  const actions = new Map(targets.map(platform =>
    [platform, draftAction(mode, tasks.find(task => task.platform === platform)?.state)] as const));
  return {
    actions,
    targets: targets.filter(platform => actions.get(platform) !== 'skip'),
    needsUpload: targets.some(platform => actions.get(platform) === 'upload')
  };
}

export function trackDraftProgress(projectId: number) {
  const followed = new Set<VideoPublishPlatform>();
  let jobId = '';
  return (progress: VideoPublishProgress): 'ignore' | 'follow' | 'refresh' => {
    if (projectId !== progress.projectId || (jobId && jobId !== progress.jobId)) return 'ignore';
    jobId = progress.jobId;
    if (progress.status !== 'uploading' && progress.status !== 'filling') return 'refresh';
    if (followed.has(progress.platform)) return 'refresh';
    followed.add(progress.platform);
    return 'follow';
  };
}
