import { useEffect, useState } from 'react';
import { Button } from '../../../shared/ui/Button';
import type { AutoListingApi } from './api';
import type { ListingDraftsPageVM, ListingDraftStatus } from './types';

const labels: Record<ListingDraftStatus, string> = {
  generating: '生成中', draft: '待确认', ready: '待发布', publishing: '发布中',
  publish_unknown: '发布待核对', published: '已发布', archived: '已归档', failed: '生成失败',
};

export function RecentDrafts({ api, accountId, busy, resume }: {
  api: AutoListingApi; accountId: string; busy: boolean; resume: (id: string) => Promise<void>;
}) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ListingDraftsPageVM>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setData(undefined);
    setFailed(false);
    void api.listDrafts({ accountId, page, pageSize: 5 }).then(
      next => { if (active) setData(next); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [api, accountId, page, retry]);

  if (failed) return <div role="alert">草稿列表加载失败。<Button variant="ghost" type="button" onClick={() => setRetry(value => value + 1)}>重试</Button></div>;
  if (!data) return <span role="status" className="ui-field-hint">正在读取最近草稿…</span>;
  if (!data.total) return null;
  return <details className="auto-listing-recent" open={page > 1 || data.items.some(item => item.status === 'publish_unknown')}>
    <summary>最近草稿（{data.total}）</summary>
    {data.items.map(item => <button type="button" key={item.id} disabled={busy} onClick={() => void resume(item.id)}>
      <span>{item.title || item.promptText}</span>
      <small>{labels[item.status]} · {new Date(item.updatedAt).toLocaleDateString('zh-CN')}</small>
    </button>)}
    {data.totalPages > 1 && <div className="auto-listing-actions">
      <Button variant="ghost" type="button" disabled={page <= 1 || busy} onClick={() => setPage(page - 1)}>上一页</Button>
      <Button variant="ghost" type="button" disabled={page >= data.totalPages || busy} onClick={() => setPage(page + 1)}>下一页</Button>
    </div>}
  </details>;
}
