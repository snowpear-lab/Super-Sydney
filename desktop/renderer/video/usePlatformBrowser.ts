import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { VideoPlatformConfigView, VideoPublisherViewState } from '../../shared';
import { readableError, visibleStageBounds } from '../ui';

export function usePlatformBrowser(
  scope: 'publish' | 'collect', platforms: VideoPlatformConfigView[], overlay: boolean, notify: (message: string) => void
) {
  const api = window.sydney;
  const publish = scope === 'publish';
  const open = publish ? api.openVideoPublisherView : api.openVideoCollectionView;
  const get = publish ? api.getVideoPublisherView : api.getVideoCollectionView;
  const close = publish ? api.closeVideoPublisherView : api.closeVideoCollectionView;
  const setBounds = publish ? api.setVideoPublisherViewBounds : api.setVideoCollectionViewBounds;
  const subscribe = publish ? api.onVideoPublisherViewChanged : api.onVideoCollectionViewChanged;
  const [platform, setPlatform] = useState('douyin');
  const [viewState, setViewState] = useState<VideoPublisherViewState | null>(null);
  const [expanded, setExpanded] = useState(false);
  const showExpanded = expanded && !overlay;
  const panelRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const viewRequest = useRef(0);
  const selected = useRef(platform);
  const active = platforms.find(item => item.id === platform) ?? platforms[0];

  const refresh = useCallback((key: string, show = false) => {
    const request = ++viewRequest.current;
    void (show ? open(key) : get(key)).then(next => {
      if (request === viewRequest.current && next.platform === selected.current) setViewState(next);
    }).catch(error => {
      if (show && request === viewRequest.current) notify(readableError(error));
    });
  }, [get, open, notify]);

  const selectPlatform = useCallback((key: string, show = true) => {
    if (selected.current !== key) {
      selected.current = key;
      setPlatform(key);
      setViewState(null);
    }
    refresh(key, show);
  }, [refresh]);

  const reportBounds = useCallback(() => {
    const stage = stageRef.current;
    const bounds = stage?.closest('.publisher-browser.is-expanded')
      ? stage.getBoundingClientRect() : visibleStageBounds(stage);
    if (!bounds) return;
    const { x, y, width, height } = bounds;
    void setBounds({ x, y, width, height }).catch(() => undefined);
  }, [setBounds]);

  useLayoutEffect(() => {
    if (overlay) {
      void close().catch(() => undefined);
      return;
    }
    reportBounds();
  }, [close, overlay, showExpanded, reportBounds, viewState?.error, platforms]);

  useEffect(() => {
    if (!showExpanded) return;
    const previous = document.activeElement;
    expandButtonRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setExpanded(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, [showExpanded]);

  useEffect(() => {
    if (overlay || !platforms.length) return;
    const off = subscribe(key => {
      if (key === selected.current) refresh(key);
    });
    const key = platforms.some(item => item.id === selected.current) ? selected.current : 'douyin';
    selectPlatform(key);
    const observer = new ResizeObserver(reportBounds);
    if (stageRef.current) observer.observe(stageRef.current);
    if (panelRef.current) observer.observe(panelRef.current);
    window.addEventListener('resize', reportBounds);
    window.addEventListener('scroll', reportBounds, true);
    return () => {
      off();
      viewRequest.current++;
      observer.disconnect();
      window.removeEventListener('resize', reportBounds);
      window.removeEventListener('scroll', reportBounds, true);
      void close().catch(() => undefined);
    };
  }, [overlay, platforms, close, subscribe, selectPlatform, refresh, reportBounds]);

  return { active, viewState, setViewState, selectPlatform, showExpanded, setExpanded, panelRef, stageRef, expandButtonRef };
}
