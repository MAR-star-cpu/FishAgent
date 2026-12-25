import { AccountContextState } from '../../../app/AccountContextState';
import { Form } from '../../../shared/ui/Form';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAccountContext } from '../../../app/account-context';
import { createMessagesApi, type MessagesApi, type SyncDeletedConversationsResult } from '../api';
import { appendImageAttachments, clipboardImageFiles, type PendingImageAttachment } from '../attachments';
import { canSubmitComposer, insertXianyuEmojiMarker, MESSAGES_COMPOSER_PLACEHOLDER, moveXianyuEmojiCursor, removeXianyuEmojiMarkerAtCursor } from '../composer';
import { useMessagesController } from '../controller';
import type { ConversationVM } from '../types';
import { filterConversations } from '../model';
import { emojiURL, renderXianyuTextWithCaret, xianyuEmojis } from '../xianyu-emojis';
import { ConnectionBanner } from './ConnectionBanner';
import { ConversationList, ConversationListState, conversationPeerRoleBadge } from './ConversationList';
import type { ConversationTradeRole } from '../types';
import { MessageTimeline } from './MessageTimeline';
import { ConversationListSkeleton, TimelineSkeleton } from './MessagesSkeletons';
import { SearchField } from '../../../shared/ui/SearchField';
import './messages.css';

export function readConversationIdFromLocation(): string | undefined {
  return typeof window === 'undefined' ? undefined : new URLSearchParams(window.location.search).get('conversationId') ?? undefined;
}

export function MessagesPage({ api: providedApi, active = true }: { api?: MessagesApi; active?: boolean }) {
  const { accounts, currentAccountId, currentAccount, accountsLoading, accountsError } = useAccountContext();
  const api = useMemo(() => providedApi ?? createMessagesApi({ get: async () => { throw new Error('messages api unavailable'); } }), [providedApi]);
  const controller = useMessagesController({ api, accountId: currentAccountId, enabled: active });
  const [requestedConversationId, setRequestedConversationId] = useState<string | undefined>(readConversationIdFromLocation);
  const consumedConversationIdRef = useRef<string | undefined>(undefined);
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [roleFilter, setRoleFilter] = useState<'all' | ConversationTradeRole>('all');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [pendingImages, setPendingImages] = useState<PendingImageAttachment[]>([]);
  const [attachmentPreviewUrl, setAttachmentPreviewUrl] = useState<string | null>(null);
  const [chatImagePreviewUrl, setChatImagePreviewUrl] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ConversationVM | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [syncingDeleted, setSyncingDeleted] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [recycleOpen, setRecycleOpen] = useState(false);
  const [deletedConversations, setDeletedConversations] = useState<ConversationVM[]>([]);
  const [deletedPhase, setDeletedPhase] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [deletedError, setDeletedError] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [composerSelection, setComposerSelection] = useState({ start: 0, end: 0 });
  const [composerFocused, setComposerFocused] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const composerToolsRef = useRef<HTMLDivElement>(null);
  const pendingImagesRef = useRef<PendingImageAttachment[]>([]);
  const activeConversation = controller.state.conversations.find((conversation) => conversation.conversationId === controller.state.activeConversationId);
  const visibleConversations = useMemo(() => {
    const filtered = filterConversations(controller.state.conversations, search, unreadOnly);
    if (roleFilter === 'all') return filtered;
    return filtered.filter((conversation) => (conversation.tradeRole ?? 'unknown') === roleFilter);
  }, [controller.state.conversations, search, unreadOnly, roleFilter]);
  const conversationsLoading = controller.state.listPhase === 'loading';

  useEffect(() => { pendingImagesRef.current = pendingImages; }, [pendingImages]);

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const syncRequestedConversation = () => {
      consumedConversationIdRef.current = undefined;
      setRequestedConversationId(readConversationIdFromLocation());
    };
    syncRequestedConversation();
    window.addEventListener('popstate', syncRequestedConversation);
    return () => window.removeEventListener('popstate', syncRequestedConversation);
  }, [active]);

  useEffect(() => {
    if (!requestedConversationId || consumedConversationIdRef.current === requestedConversationId || controller.state.listPhase !== 'success') return;
    if (!controller.state.conversations.some((conversation) => conversation.conversationId === requestedConversationId)) return;
    consumedConversationIdRef.current = requestedConversationId;
    if (controller.state.activeConversationId !== requestedConversationId) controller.setActiveConversation(requestedConversationId);
  }, [controller, requestedConversationId, controller.state.activeConversationId, controller.state.conversations, controller.state.listPhase]);

  useEffect(() => () => {
    pendingImagesRef.current.forEach((item) => URL.revokeObjectURL(item.url));
  }, []);

  useEffect(() => {
    setDraft('');
    setComposerSelection({ start: 0, end: 0 });
    setComposerFocused(false);
    setEmojiOpen(false);
    setPendingImages((previous) => {
      previous.forEach((item) => URL.revokeObjectURL(item.url));
      return [];
    });
    setAttachmentPreviewUrl(null);
    setChatImagePreviewUrl(null);
  }, [controller.state.activeConversationId, currentAccountId]);

  useEffect(() => {
    if (!attachmentPreviewUrl && !chatImagePreviewUrl) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') { setAttachmentPreviewUrl(null); setChatImagePreviewUrl(null); } };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [attachmentPreviewUrl, chatImagePreviewUrl]);

  const addImageFiles = (files: readonly (File | null | undefined)[]) => {
    setPendingImages((previous) => appendImageAttachments(previous, files));
    setAttachmentPreviewUrl(null);
  };

  const removePendingImage = (attachmentId: string) => {
    setPendingImages((previous) => {
      const removed = previous.find((item) => item.id === attachmentId);
      if (removed) URL.revokeObjectURL(removed.url);
      if (attachmentPreviewUrl === removed?.url) setAttachmentPreviewUrl(null);
      return previous.filter((item) => item.id !== attachmentId);
    });
  };

  const resizeComposer = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 128)}px`;
  };

  useEffect(() => { requestAnimationFrame(resizeComposer); }, [draft]);

  const insertEmoji = (name: string) => {
    const textarea = textareaRef.current;
    const start = textarea?.selectionStart ?? draft.length;
    const end = textarea?.selectionEnd ?? draft.length;
    const result = insertXianyuEmojiMarker(draft, start, end, name);
    setDraft(result.value);
    setComposerSelection({ start: result.cursor, end: result.cursor });
    setComposerFocused(true);
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(result.cursor, result.cursor);
      resizeComposer();
    });
  };

  const syncComposerSelection = (textarea: HTMLTextAreaElement) => {
    setComposerSelection({ start: textarea.selectionStart ?? 0, end: textarea.selectionEnd ?? 0 });
  };

  const normalizeComposerSelection = (textarea: HTMLTextAreaElement) => {
    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? start;
    if (start === end) {
      const snapped = moveXianyuEmojiCursor(textarea.value, start, 'ArrowRight');
      if (snapped !== start) textarea.setSelectionRange(snapped, snapped);
    }
    syncComposerSelection(textarea);
  };

  useEffect(() => {
    if (!emojiOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (composerToolsRef.current?.contains(event.target as Node)) return;
      setEmojiOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [emojiOpen]);

  const handleDeleteConversation = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await controller.deleteConversation(deleteTarget.conversationId);
      setDeleteTarget(null);
      setNotice({ kind: 'ok', text: '已在平台隐藏该会话记录，不影响闲鱼 App；对方发来新消息时会自动恢复显示。' });
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '删除会话失败，请重试。' });
    } finally {
      setDeleting(false);
    }
  };

  const handleSyncDeleted = async () => {
    if (syncingDeleted) return;
    setSyncingDeleted(true);
    setNotice(null);
    try {
      const result: SyncDeletedConversationsResult = await controller.syncDeletedConversations();
      setNotice({ kind: 'ok', text: `已同步 ${result.checked} 个会话，其中 ${result.missing} 个在闲鱼侧已无记录，隐藏了 ${result.deleted} 个。对方发来新消息时会自动恢复显示。` });
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '同步删除状态失败，未做任何删除，请重试。' });
    } finally {
      setSyncingDeleted(false);
    }
  };

  const loadDeletedConversations = async () => {
    setDeletedPhase('loading');
    setDeletedError(null);
    try {
      const result = await controller.listDeletedConversations();
      setDeletedConversations(result.items);
      setDeletedPhase('success');
    } catch (error) {
      setDeletedError(error instanceof Error ? error.message : '回收站加载失败，请重试。');
      setDeletedPhase('error');
    }
  };

  const openRecycleBin = () => {
    setRecycleOpen(true);
    void loadDeletedConversations();
  };

  const handleRestoreConversation = async (conversation: ConversationVM) => {
    if (restoringId) return;
    setRestoringId(conversation.conversationId);
    try {
      await controller.restoreConversation(conversation.conversationId);
      setNotice({ kind: 'ok', text: `已恢复与「${conversation.buyerDisplayName?.trim() || conversation.buyerRef}」的会话。` });
      await loadDeletedConversations();
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '恢复会话失败，请重试。' });
    } finally {
      setRestoringId(null);
    }
  };

  const handleComposerSubmit = async () => {
    if (controller.state.sendPhase === 'submitting') return;
    const text = draft.trim();
    if (!canSubmitComposer(text, pendingImages.length > 0)) return;
    if (text) {
      try {
        await controller.sendMessage(text);
        setDraft('');
      } catch {
        return;
      }
    }
    for (const image of pendingImages) {
      try {
        await controller.sendImage(image.file);
        removePendingImage(image.id);
      } catch {
        return;
      }
    }
    setEmojiOpen(false);
  };

  if (accountsLoading || accountsError || !currentAccountId || !currentAccount) return <AccountContextState />;

  return <section className="page-stack messages-domain" data-messages-domain>
    <div className="messages-layout card panel">
      <h1 className="messages-visually-hidden">在线聊天</h1>
      <aside className="messages-sidebar">
        <div className="messages-sidebar-header"><div><strong>会话</strong>{conversationsLoading ? <small className="messages-header-loading" role="status" aria-label="正在加载会话"><span className="messages-header-loading-line" aria-hidden="true" /></small> : <small>{controller.state.conversations.length} 个已加载{controller.state.hasMore ? '，还有更多' : ''}</small>}</div><button className="icon-button messages-refresh-button" type="button" onClick={() => void controller.reload()} aria-label="刷新会话" title="刷新会话"><svg className="messages-refresh-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.7-3L4 10" /><path d="M4 5v5h5" /><path d="M4 13a8 8 0 0 0 14.7 3L20 14" /><path d="M20 19v-5h-5" /></svg></button></div>
        <div className="messages-sidebar-tools">
          <SearchField className="messages-search" aria-label="搜索会话" placeholder="搜索用户、商品或消息" value={search} onChange={(event) => setSearch(event.target.value)} onClear={() => setSearch('')} clearable />
          <div className="messages-filter-tabs" aria-label="会话筛选"><button type="button" aria-pressed={!unreadOnly} className={!unreadOnly ? 'active' : ''} onClick={() => setUnreadOnly(false)}>全部会话</button><button type="button" aria-pressed={unreadOnly} className={unreadOnly ? 'active' : ''} onClick={() => setUnreadOnly(true)}>未读{controller.state.conversations.filter((item) => item.unreadCount > 0).length ? ` (${controller.state.conversations.filter((item) => item.unreadCount > 0).length})` : ''}</button></div>
          <button className="messages-sync-deleted" type="button" onClick={() => void handleSyncDeleted()} disabled={syncingDeleted} title="以闲鱼服务端会话列表为准比对：连续 3 次缺失或超过 24 小时未出现的会话才会在平台隐藏。手机 App 里删除的记录若服务端仍保留，不会在此隐藏。">{syncingDeleted ? '正在同步删除状态…' : '同步删除状态'}</button>
          <button className="messages-sync-deleted" type="button" onClick={openRecycleBin} title="查看已删除的会话并手动恢复回列表；对方发来新消息时也会自动恢复。">回收站</button>
          {notice && <div className={`messages-sync-result${notice.kind === 'error' ? ' error' : ''}`} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}</div>}
          <div className="messages-role-filter-tabs" aria-label="身份筛选">
            <button type="button" aria-pressed={roleFilter === 'all'} className={roleFilter === 'all' ? 'active' : ''} onClick={() => setRoleFilter('all')}>全部</button>
            <button type="button" aria-pressed={roleFilter === 'seller'} className={roleFilter === 'seller' ? 'active' : ''} onClick={() => setRoleFilter('seller')}>我卖东西</button>
            <button type="button" aria-pressed={roleFilter === 'buyer'} className={roleFilter === 'buyer' ? 'active' : ''} onClick={() => setRoleFilter('buyer')}>我买东西</button>
            <button type="button" aria-pressed={roleFilter === 'unknown'} className={roleFilter === 'unknown' ? 'active' : ''} onClick={() => setRoleFilter('unknown')}>待确认</button>
          </div>
        </div>
        {recycleOpen ? <section className="messages-recycle-bin" aria-label="回收站">
          <div className="messages-recycle-bin-head"><button className="btn ghost btn-small" type="button" onClick={() => setRecycleOpen(false)}>← 返回会话列表</button><strong>回收站</strong><span>{deletedConversations.length} 个已删除</span></div>
          {deletedPhase === 'loading' && <ConversationListState>正在加载已删除的会话…</ConversationListState>}
          {deletedPhase === 'error' && <ConversationListState error role="alert">{deletedError}<button className="btn ghost" type="button" onClick={() => void loadDeletedConversations()}>重试</button></ConversationListState>}
          {deletedPhase === 'success' && deletedConversations.length === 0 && <ConversationListState><strong>回收站为空</strong><span>已删除的会话会显示在这里，可手动恢复回列表。</span></ConversationListState>}
          {deletedPhase === 'success' && deletedConversations.length > 0 && <ol className="messages-recycle-list">
            {deletedConversations.map((conversation) => <li key={conversation.conversationId} className="messages-recycle-item" data-testid={`deleted-conversation-${conversation.conversationId}`}>
              <div className="messages-recycle-item-info"><strong>{conversation.buyerDisplayName?.trim() || conversation.buyerRef}</strong><span>{conversation.itemTitle || '未关联商品'}</span><small>删除于 {conversation.deletedAt ? conversation.deletedAt.replace('T', ' ').replace(/\.\d{3}Z$/, '') : '—'}</small></div>
              <button className="btn primary btn-small" type="button" disabled={restoringId === conversation.conversationId} data-testid={`restore-conversation-${conversation.conversationId}`} onClick={() => void handleRestoreConversation(conversation)}>{restoringId === conversation.conversationId ? '恢复中…' : '恢复'}</button>
            </li>)}
          </ol>}
        </section> : <>
        {controller.state.listPhase === 'loading' && <ConversationListSkeleton />}
        {controller.state.listPhase === 'empty' && <ConversationListState>当前账号暂无会话。</ConversationListState>}
        {controller.state.listPhase === 'forbidden' && <ConversationListState error role="alert">无权读取该账号会话。</ConversationListState>}
        {controller.state.listPhase === 'error' && <ConversationListState error role="alert">{controller.state.error?.message}<button className="btn ghost" type="button" onClick={() => void controller.reload()}>重试</button></ConversationListState>}
        {controller.state.listPhase === 'success' && visibleConversations.length === 0 && <ConversationListState><strong>没有匹配的会话</strong><span>试试用户昵称、商品标题或最后一条消息。</span></ConversationListState>}
        {controller.state.listPhase === 'success' && visibleConversations.length > 0 && <ConversationList conversations={visibleConversations} activeConversationId={controller.state.activeConversationId} onSelect={controller.setActiveConversation} onDelete={(conversation) => setDeleteTarget(conversation)} hasMore={Boolean(search.trim() === '' && !unreadOnly && roleFilter === 'all' && controller.state.hasMore)} loadingMore={controller.state.loadingMore} onLoadMore={() => void controller.loadMoreConversations()} />}
        </>}
      </aside>
      <main className="messages-main">
        <header className="messages-main-header">
          <div className="messages-main-identity">
            <span className="messages-main-avatar">{activeConversation?.buyerAvatarUrl ? <img src={activeConversation.buyerAvatarUrl} alt="" /> : (activeConversation?.buyerDisplayName || activeConversation?.buyerRef || '会').slice(0, 1)}</span>
            <div>
              <span className="messages-main-title-row">
                <strong>{activeConversation?.buyerDisplayName || activeConversation?.buyerRef || '选择会话'}</strong>
                {(() => {
                  const badge = conversationPeerRoleBadge(activeConversation?.tradeRole);
                  return badge ? <span className={`messages-role-badge ${badge.className}`}>对方：{badge.label}</span> : null;
                })()}
              </span>
              <small>{activeConversation ? `用户 ID：${activeConversation.buyerRef}${activeConversation.tradeRole === 'buyer' ? ' · 当前账号为买家（不自动回复）' : activeConversation.tradeRole === 'unknown' ? ' · 买卖角色待确认（暂不自动回复）' : ''}` : '从左侧选择一个会话'}</small>
            </div>
          </div>
          <div className="messages-main-header-meta"><span>{activeConversation?.itemTitle || '未关联商品'}</span><span className="messages-live-badge">真实连接</span><span className={`messages-connection-dot ${controller.state.realtimePhase}`} aria-hidden="true" /><ConnectionBanner phase={controller.state.realtimePhase} onRetry={controller.retryRealtime} /></div>
        </header>
        {controller.state.activeConversationId ? <>
          <MessageTimeline
            messages={controller.state.messages}
            phase={controller.state.timelinePhase}
            hasMoreHistory={controller.state.hasMoreHistory}
            loadingMoreHistory={controller.state.loadingMoreHistory}
            onLoadMore={() => void controller.loadMoreMessages()}
            onOpenImage={setChatImagePreviewUrl}
            inboundParticipant={{ displayName: activeConversation?.buyerDisplayName || activeConversation?.buyerRef || (activeConversation?.tradeRole === 'buyer' ? '卖家' : activeConversation?.tradeRole === 'unknown' ? '对方' : '买家'), avatarUrl: activeConversation?.buyerAvatarUrl }}
            outboundParticipant={{ displayName: currentAccount.displayName || currentAccount.sellerRef || '我', avatarUrl: currentAccount.avatarUrl }}
          />
          <Form className="messages-composer" onSubmit={(event) => { event.preventDefault(); void handleComposerSubmit(); }}>
            <div className="messages-composer-inner">
              <div className="messages-composer-shell">
                {pendingImages.length > 0 && <div className="messages-inline-attachments" aria-label="待发送附件">
                  {pendingImages.map((pendingImage, index) => <div key={pendingImage.id} className="messages-inline-attachment">
                    <button className="messages-inline-attachment-trigger" type="button" aria-label={`预览待发送图片 ${index + 1}`} onClick={() => setAttachmentPreviewUrl(pendingImage.url)}>
                      <img src={pendingImage.url} alt="待发送图片缩略图" />
                    </button>
                    <button className="messages-attachment-remove" type="button" aria-label={`移除附件 ${index + 1}`} onClick={() => removePendingImage(pendingImage.id)}>×</button>
                  </div>)}
                </div>}
                <div className="messages-composer-assist-row">
                  <div ref={composerToolsRef} className="messages-composer-tools">
                    <button className="messages-tool-button" type="button" aria-label="添加图片附件" onClick={() => { setEmojiOpen(false); imageInputRef.current?.click(); }}>+</button>
                    <button className="messages-tool-button messages-emoji-button" type="button" aria-label="插入闲鱼表情" aria-expanded={emojiOpen} onClick={() => setEmojiOpen((open) => !open)}>☺</button>
                    <span className="messages-ai-assist-label">
                      {activeConversation?.tradeRole === 'buyer'
                        ? '买方会话 · 已拦截卖家自动回复'
                        : activeConversation?.tradeRole === 'unknown'
                          ? '角色待确认 · 已暂停卖家自动回复'
                          : 'AI 建议回复已开启'}
                    </span>
                    <input ref={imageInputRef} className="messages-file-input" type="file" accept="image/*" multiple onChange={(event) => { addImageFiles(Array.from(event.target.files ?? [])); event.currentTarget.value = ''; }} />
                    {emojiOpen && <div className="messages-emoji-picker" role="dialog" aria-label="闲鱼表情选择器">{xianyuEmojis.map(([name, url], index) => <button key={`${name}-${index}`} type="button" aria-label={`插入${name}`} title={name} onClick={() => insertEmoji(name)}><img src={emojiURL(url)} alt={name} /></button>)}</div>}
                  </div>
                </div>
                <div className="messages-composer-editor">
                  {draft && <div className="messages-composer-visual" aria-hidden="true">{renderXianyuTextWithCaret(draft, composerFocused && composerSelection.start === composerSelection.end ? composerSelection.start : undefined)}</div>}
                  <textarea ref={textareaRef} className={draft ? 'messages-composer-input messages-composer-input--masked' : 'messages-composer-input'} aria-label="消息内容" value={draft} maxLength={2000} rows={1} onFocus={(event) => { setComposerFocused(true); normalizeComposerSelection(event.currentTarget); }} onBlur={() => setComposerFocused(false)} onSelect={(event) => syncComposerSelection(event.currentTarget)} onMouseUp={(event) => { const textarea = event.currentTarget; requestAnimationFrame(() => normalizeComposerSelection(textarea)); }} onChange={(event) => { setDraft(event.target.value); syncComposerSelection(event.currentTarget); }} onPaste={(event) => { const images = clipboardImageFiles(event.clipboardData); if (images.length === 0) return; event.preventDefault(); addImageFiles(images); }} onKeyDown={(event) => { if (event.nativeEvent.isComposing) return; const hasModifier = event.shiftKey || event.metaKey || event.ctrlKey || event.altKey; if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !hasModifier) { const cursor = event.currentTarget.selectionStart ?? 0; const end = event.currentTarget.selectionEnd ?? cursor; if (cursor === end) { const nextCursor = moveXianyuEmojiCursor(event.currentTarget.value, cursor, event.key); if (nextCursor !== cursor) { event.preventDefault(); event.currentTarget.setSelectionRange(nextCursor, nextCursor); syncComposerSelection(event.currentTarget); return; } } } if ((event.key === 'Backspace' || event.key === 'Delete') && !hasModifier) { const result = removeXianyuEmojiMarkerAtCursor(event.currentTarget.value, event.currentTarget.selectionStart ?? 0, event.currentTarget.selectionEnd ?? 0, event.key); if (result.handled) { event.preventDefault(); setDraft(result.value); setComposerSelection({ start: result.cursor, end: result.cursor }); requestAnimationFrame(() => { textareaRef.current?.focus(); textareaRef.current?.setSelectionRange(result.cursor, result.cursor); resizeComposer(); }); return; } } if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} placeholder={MESSAGES_COMPOSER_PLACEHOLDER} />
                </div>
                <div className="messages-composer-footer">
                  <div className="messages-composer-shortcuts">
                    <span>按 Enter 发送 · Shift + Enter 换行</span>
                    <span className={controller.state.sendPhase === 'error' ? 'messages-send-error' : 'messages-send-status'} role={controller.state.sendPhase === 'error' ? 'alert' : undefined}>{controller.state.sendPhase === 'submitting' ? '正在发送…' : controller.state.sendPhase === 'sent' ? '已发送' : controller.state.sendError ?? ''}</span>
                  </div>
                  <button className="messages-send-button" type="submit" disabled={!canSubmitComposer(draft, pendingImages.length > 0) || controller.state.sendPhase === 'submitting'}>
                    <svg className="messages-send-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m4 4 16 8-16 8 3.5-8L4 4Z" /><path d="M7.5 12H20" /></svg>
                    <span>发送</span>
                  </button>
                </div>
              </div>
            </div>
          </Form>
          {(chatImagePreviewUrl || attachmentPreviewUrl) && <div className="messages-image-lightbox" role="dialog" aria-modal="true" aria-label="图片预览" onClick={() => { setAttachmentPreviewUrl(null); setChatImagePreviewUrl(null); }}>
            <div className="messages-lightbox-content" onClick={(event) => event.stopPropagation()}>
              <button className="messages-lightbox-close" type="button" aria-label="关闭图片预览" onClick={() => { setAttachmentPreviewUrl(null); setChatImagePreviewUrl(null); }}>×</button>
              <img src={chatImagePreviewUrl ?? attachmentPreviewUrl ?? ''} alt={chatImagePreviewUrl ? '聊天图片大图预览' : '待发送图片大图预览'} />
            </div>
          </div>}
        </> : controller.state.listPhase === 'loading' ? <TimelineSkeleton /> : <div className="messages-state messages-empty-main"><strong>选择一个会话开始查看</strong><span>左侧可以搜索、筛选并选择全部会话。</span></div>}
      </main>
    </div>
    {deleteTarget && <div className="messages-delete-confirm" role="dialog" aria-modal="true" aria-label="删除会话确认">
      <div className="messages-delete-confirm-card">
        <strong>删除这个会话？</strong>
        <p>将隐藏与「{deleteTarget.buyerDisplayName?.trim() || deleteTarget.buyerRef}」的会话记录，仅在平台隐藏，不会删除闲鱼 App 里的记录，也不会通知对方。对方发来新消息时会自动恢复显示。</p>
        <div className="messages-delete-confirm-actions">
          <button className="btn ghost" type="button" onClick={() => setDeleteTarget(null)} disabled={deleting}>取消</button>
          <button className="btn" type="button" onClick={() => void handleDeleteConversation()} disabled={deleting}>{deleting ? '正在删除…' : '删除会话'}</button>
        </div>
      </div>
    </div>}
  </section>;
}
