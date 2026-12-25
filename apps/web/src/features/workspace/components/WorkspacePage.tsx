import { AccountContextState } from '../../../app/AccountContextState';
import { Form } from '../../../shared/ui/Form';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useAccountContext } from '../../../app/account-context';
import { isWorkspaceRunActive, isWorkspaceRunReconnectable, useWorkspaceController } from '../controller';
import { buildWorkspaceMessages } from '../messages';
import { extractLatestWorkspacePlan } from '../plan';
import type { WorkspaceApi } from '../api';
import type { WorkspaceConfirmationVM, WorkspaceMessageVM, WorkspaceOutboxVM, WorkspaceRunStatus, WorkspaceRunVM, WorkspaceSessionVM, WorkspaceState } from '../types';
import { appendWorkspaceAttachments, buildWorkspaceAttachmentPayloads, buildWorkspaceInstruction, clipboardImageFiles, formatWorkspaceFileSize, type WorkspaceAttachment } from '../attachments';
import { SearchField } from '../../../shared/ui/SearchField';
import { Button } from '../../../shared/ui/Button';
import { Toast } from '../../../shared/ui/Toast';
import { MarkdownContent } from '../../../shared/ui/MarkdownContent';
import { buildWorkspaceActivityItems, isLowSignalSummary, isMeaningfulToolDetail, shouldDisplayToolActionLabel, workspaceToolActionIcon, type WorkspaceActivityItem } from './workspaceActivity';
import { WorkspacePlanCard } from './WorkspacePlanCard';
import './workspace.css';

export interface WorkspacePageProps { api: WorkspaceApi; }
const terminalStatuses = new Set<WorkspaceRunStatus>(['succeeded', 'partially_succeeded', 'failed', 'cancelled', 'expired']);
const COMPOSER_MIN_HEIGHT = 48;
const COMPOSER_MAX_HEIGHT = 120;

const WORKSPACE_QUICK_TEMPLATES = [
  {
    id: 'full-diagnosis',
    tag: '经营分析',
    title: '全域运营诊断',
    description: '汇总近 7 天销售、履约、商品自动化与客服健康度，按 P0/P1/P2 输出异常与行动建议',
    prompt: '请对当前账号执行近 7 天全域运营诊断，分析销售趋势、履约异常、商品自动化与知识库缺口、卡券库存风险和客服自动回复表现，按优先级给出可执行优化方案。',
  },
  {
    id: 'order-fulfillment',
    tag: '履约排查',
    title: '异常订单与发货排查',
    description: '筛查待发货、发货失败与售后退款订单，定位失败原因并准备受控处理方案',
    prompt: '请分析近 7 天订单与履约情况，重点排查待发货、发货失败及售后退款订单，列出异常订单号与原因，并给出下一步处理建议。',
  },
  {
    id: 'product-coupon-audit',
    tag: '商品与卡券',
    title: '自动化与库存体检',
    description: '检查热销商品自动发货覆盖率、知识库缺失及耗尽/低库存卡券批次',
    prompt: '请体检当前账号的商品与卡券配置：找出热销但未开启自动发货或缺少知识库的商品，以及已耗尽或低库存的卡券批次。',
  },
  {
    id: 'customer-service',
    tag: '客服质量',
    title: '自动回复与转人工分析',
    description: '分析近 24 小时自动回复完成率、失败错误码分布与未读买家会话',
    prompt: '请分析当前账号近 24 小时客服自动回复完成率、P95 耗时、失败原因分布与未读买家会话情况，给出配置优化建议。',
  },
] as const;

export function getComposerTextareaMetrics(scrollHeight: number, minHeight = COMPOSER_MIN_HEIGHT, maxHeight = COMPOSER_MAX_HEIGHT) {
  const safeScrollHeight = Number.isFinite(scrollHeight) ? Math.max(0, scrollHeight) : 0;
  const safeMaxHeight = Math.max(minHeight, maxHeight);
  return {
    height: Math.min(Math.max(safeScrollHeight, minHeight), safeMaxHeight),
    overflowY: safeScrollHeight > safeMaxHeight ? 'auto' as const : 'hidden' as const,
  };
}

function resizeComposerTextarea(textarea: HTMLTextAreaElement | null) {
  if (!textarea) return;
  textarea.style.height = 'auto';
  const metrics = getComposerTextareaMetrics(textarea.scrollHeight);
  textarea.style.height = `${metrics.height}px`;
  textarea.style.overflowY = metrics.overflowY;
}

export function scrollMessageStreamToLatest(stream: Pick<HTMLElement, 'scrollTop' | 'scrollHeight'> | null | undefined): void {
  if (!stream) return;
  stream.scrollTop = stream.scrollHeight;
}

function statusLabel(status: string): string {
  const labels: Record<string, string> = { queued: '排队中', running: '运行中', waiting_confirmation: '需要人工确认', executing: '执行中', retrying: '重试中', cancelling: '取消中', succeeded: '已完成', partially_succeeded: '部分完成', failed: '失败', cancelled: '已取消', expired: '已过期', pending: '待执行', skipped: '已跳过' };
  return labels[status] ?? status;
}
function statusTone(status: string): string { if (status === 'succeeded') return 'ok'; if (status === 'failed' || status === 'expired') return 'danger'; if (status === 'cancelled' || status === 'skipped') return 'muted'; return 'info'; }
function formatTime(value?: string): string { if (!value) return '—'; const date = new Date(value); if (Number.isNaN(date.getTime())) return value; return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }

export function shouldUseWorkspaceDraftMode(draftMode: boolean, phase: WorkspaceState['phase'], sessionCount: number, search: string): boolean {
  return draftMode || (phase === 'empty' && sessionCount === 0 && !search.trim());
}

export function WorkspacePage({ api }: WorkspacePageProps) {
  const { currentAccountId, currentAccount, accountsLoading, accountsError } = useAccountContext();
  const controller = useWorkspaceController({ api, accountId: currentAccountId });
  const { state, search, markSessionViewed } = controller;
  const [instruction, setInstruction] = useState('');
  const [draftMode, setDraftMode] = useState(false);
  const [expandedTrace, setExpandedTrace] = useState<string | null>(null);
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceSessionVM | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<WorkspaceAttachment[]>([]);
  const [attachmentPreviewUrl, setAttachmentPreviewUrl] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const instructionRef = useRef<HTMLTextAreaElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const pendingAttachmentsRef = useRef<WorkspaceAttachment[]>([]);
  const messageStreamRef = useRef<HTMLDivElement>(null);
  const lastMessageStreamKeyRef = useRef('');
  // An empty Workspace is already a valid new-conversation state. Keep the
  // composer open so the first instruction can create the session inline.
  const isDraftMode = shouldUseWorkspaceDraftMode(draftMode, state.phase, state.sessions.length, search);
  useEffect(() => { if (isDraftMode) instructionRef.current?.focus(); }, [isDraftMode]);
  useLayoutEffect(() => { resizeComposerTextarea(instructionRef.current); }, [instruction]);
  useEffect(() => { pendingAttachmentsRef.current = pendingAttachments; }, [pendingAttachments]);
  useEffect(() => () => { pendingAttachmentsRef.current.forEach((attachment) => URL.revokeObjectURL(attachment.url)); }, []);
  useEffect(() => {
    setPendingAttachments((previous) => {
      previous.forEach((attachment) => URL.revokeObjectURL(attachment.url));
      return [];
    });
    setAttachmentPreviewUrl(null);
  }, [state.activeSessionId, currentAccountId]);
  useEffect(() => {
    if (!state.error || state.phase === 'forbidden') { setErrorToast(null); return; }
    setErrorToast(state.error);
    const timer = window.setTimeout(() => setErrorToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [state.error, state.phase]);

  const visibleSessions = useMemo(() => state.sessions, [state.sessions]);
  const activeSession = isDraftMode ? undefined : state.sessions.find((session) => session.id === state.activeSessionId);
  const currentRun = state.run && activeSession && state.run.sessionId === activeSession.id ? state.run : null;
  const activeSessionDisplayTitle = activeSession?.title;
  useEffect(() => {
    if (isDraftMode || !activeSession) return;
    markSessionViewed(activeSession.id, currentRun?.runId ?? activeSession.runId);
  }, [activeSession, currentRun?.runId, isDraftMode, markSessionViewed]);
  useEffect(() => { setExpandedTrace(null); }, [state.activeSessionId, currentRun?.runId]);
  const currentRunMessages = currentRun ? buildWorkspaceMessages(currentRun, state.events) : [];
  const currentPlan = currentRun ? extractLatestWorkspacePlan(state.events, currentRun.runId) : undefined;
  const historyMessages = state.messages.filter((message) => !currentRun || message.runId !== currentRun.runId);
  const messages = isDraftMode ? [] : currentRun ? [...historyMessages, ...currentRunMessages] : state.messages;
  const showConfirmation = !isDraftMode && Boolean(currentRun?.status === 'waiting_confirmation' && state.confirmation);
  const latestOutbox = state.outbox[state.outbox.length - 1];
  const showOutbox = !isDraftMode && Boolean(currentRun && latestOutbox && (latestOutbox.status !== 'succeeded' || latestOutbox.externalOutcome === 'unknown' || Boolean(formatOutboxResult(latestOutbox.result))));
  const isWaitingConfirmation = !isDraftMode && currentRun?.status === 'waiting_confirmation';
  const isStreamingRun = !isDraftMode && Boolean(currentRun && isWorkspaceRunActive(currentRun.status) && currentRun.status !== 'waiting_confirmation');
  const composerBusy = state.submitting || state.actionSubmitting || state.conversationLoading;
  const hasStreamContent = messages.length > 0 || showConfirmation || showOutbox;
  const visibleMessageCount = messages.filter((message) => message.type === 'user_message' || message.type === 'final_answer').length;
  useLayoutEffect(() => {
    const key = [
      ...messages.map((message) => `${message.id}:${message.content}:${message.status ?? ''}`),
      state.confirmation ? `${state.confirmation.confirmationId}:${state.confirmation.status}:${state.confirmation.updatedAt}` : '',
      ...state.outbox.map((item) => `${item.outboxId}:${item.status}:${item.updatedAt}`),
    ].join('\u0001');
    if (key === lastMessageStreamKeyRef.current) return;
    lastMessageStreamKeyRef.current = key;
    scrollMessageStreamToLatest(messageStreamRef.current);
  }, [messages, state.confirmation, state.outbox]);
  const contextMissing = !accountsLoading && !accountsError && !currentAccountId;

  function addAttachments(files: readonly (File | null | undefined)[]) {
    setPendingAttachments((previous) => appendWorkspaceAttachments(previous, files));
    setAttachmentPreviewUrl(null);
  }

  function removeAttachment(id: string) {
    setPendingAttachments((previous) => {
      const removed = previous.find((attachment) => attachment.id === id);
      if (removed) URL.revokeObjectURL(removed.url);
      if (attachmentPreviewUrl === removed?.url) setAttachmentPreviewUrl(null);
      return previous.filter((attachment) => attachment.id !== id);
    });
  }

  async function submitRun(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = instruction.trim();
    if ((!text && pendingAttachments.length === 0) || composerBusy || !currentAccountId || (!isDraftMode && activeSession?.status !== 'active')) return;
    const composedInstruction = await buildWorkspaceInstruction(text, pendingAttachments);
    const attachmentPayloads = await buildWorkspaceAttachmentPayloads(pendingAttachments);
    let sessionId = activeSession?.id;
    if (isDraftMode || !sessionId) {
      const created = await controller.createSession('新会话', composedInstruction);
      if (!created) return;
      sessionId = created.id;
      setDraftMode(false);
    }
    const run = !isDraftMode && (isStreamingRun || isWaitingConfirmation)
      ? await controller.interruptAndStartRun(composedInstruction, sessionId, attachmentPayloads)
      : await controller.startRun(composedInstruction, sessionId, attachmentPayloads);
    if (run) {
      setInstruction('');
      setPendingAttachments((previous) => { previous.forEach((attachment) => URL.revokeObjectURL(attachment.url)); return []; });
      setAttachmentPreviewUrl(null);
    }
  }
  function startDraft() { setDraftMode(true); setInstruction(''); setExpandedTrace(null); setPendingAttachments((previous) => { previous.forEach((attachment) => URL.revokeObjectURL(attachment.url)); return []; }); setAttachmentPreviewUrl(null); }
  function cancelCurrentRun() {
    if (!currentRun) return;
    if (currentRun.status === 'waiting_confirmation' && state.confirmation) void controller.cancelRun();
    else void controller.cancelActiveRun();
  }
  if (accountsLoading || accountsError || contextMissing) return <AccountContextState />;

  return <section className="page-stack workspace-domain" data-workspace-domain>
    {errorToast && <Toast message={errorToast} tone="error" onDismiss={() => setErrorToast(null)} />}
    {state.phase === 'forbidden' ? <WorkspaceState title="暂无工作区权限" message={state.error ?? '当前账号范围无法读取工作区。'} action={<button className="btn ghost" type="button" onClick={() => void controller.reload()}>重新加载</button>} />
        : <div className="workspace-surface">
          <div className="workspace-mobile-compact-header"><strong>Workspace</strong><span>{currentAccount?.displayName ?? '账号 A'} · 在线</span></div>
          <div className="workspace-page-body">
            <div className="workspace-layout">
              <aside className="workspace-sidebar">
                <section className="card workspace-sessions-panel"><div className="workspace-panel-head"><div><h2>会话</h2><p>{state.sessions.length} 个工作区会话</p></div><Button variant="primary" type="button" onClick={startDraft}>新建会话</Button></div><SearchField className="workspace-search" value={search} onChange={(event) => controller.setSearch(event.target.value)} onClear={() => controller.setSearch('')} clearable placeholder="搜索会话" aria-label="搜索会话" /><div className="workspace-session-list">{state.phase === 'loading' && visibleSessions.length === 0 && <div className="workspace-list-state">正在加载会话…</div>}{state.phase !== 'loading' && visibleSessions.length === 0 && <div className="workspace-list-state">{state.sessions.length ? '没有匹配的会话' : '还没有会话，输入指令即可自动创建'}</div>}{visibleSessions.map((session) => { const sessionRunStatus = session.id === state.activeSessionId ? (currentRun?.status ?? session.runStatus) : session.runStatus; return <SessionRow key={session.id} session={session} active={!isDraftMode && session.id === state.activeSessionId} running={Boolean(sessionRunStatus && !terminalStatuses.has(sessionRunStatus))} unread={state.unreadSessionIds.includes(session.id)} busy={state.submitting} onSwitch={() => { setDraftMode(false); if (session.status === 'active') void controller.switchSession(session.id); }} onDelete={() => setDeleteTarget(session)} />; })}</div></section>
              </aside>
              <section className={`card workspace-thread${currentRun?.status === 'waiting_confirmation' ? ' is-confirmation' : ''}`} aria-label="Workspace 对话"><header className="workspace-thread-header"><div><p className="eyebrow">连续对话</p><h2>{isDraftMode ? '新会话' : activeSessionDisplayTitle ?? '选择活跃会话'}</h2><p>{currentRun ? `${messages.length} 条消息 · Run 创建于 ${formatTime(currentRun.createdAt)}` : isDraftMode ? '输入第一条消息后，会自动创建会话并生成标题。' : '提交 Run 后，这里会展示连续的 Agent 消息流。'}</p></div><div className="workspace-thread-meta">{currentPlan && <WorkspacePlanCard plan={currentPlan} />}{currentRun && <span className={`workspace-status workspace-status-${statusTone(currentRun.status)}`}>{statusLabel(currentRun.status)}</span>}<span className={`workspace-connection workspace-connection-${state.connection}`}><span />{state.connection === 'connected' ? '实时' : state.connection === 'reconnecting' ? '重连中' : state.connection === 'connecting' ? '连接中' : '离线'}</span>{currentRun && isWorkspaceRunReconnectable(currentRun.status) && (state.connection !== 'connected' || currentRun.status === 'failed') && <button className="btn ghost workspace-reconnect-button" type="button" onClick={() => void controller.reconnectRun()}>重连</button>}</div></header>                <div ref={messageStreamRef} data-testid="workspace-message-stream" className={`workspace-message-stream${hasStreamContent ? '' : ' is-empty'}`}>{!isDraftMode && state.conversationLoading ? <WorkspaceConversationLoading /> : messages.length ? <MessageStream messages={messages} expandedTrace={expandedTrace} onToggleTrace={(id) => setExpandedTrace((current) => current === id ? null : id)} /> : <div className="workspace-empty-hub" data-testid="workspace-empty-hub"><WorkspaceState title={isDraftMode ? '开始一段新对话' : '等待首条 Run'} message={isDraftMode ? '输入指令或选择下方运营分析场景，Workspace Agent 将自主调用平台工具与 Skill 完成任务。' : activeSession ? '在下方输入一条指令，或点击运营分析模板开始受控执行。' : '请从左侧选择一个活跃会话。'} compact />{(isDraftMode || activeSession) && <div className="workspace-quick-grid" aria-label="运营分析快捷模板">{WORKSPACE_QUICK_TEMPLATES.map((tpl) => <button key={tpl.id} type="button" className="workspace-quick-card" onClick={() => { setInstruction(tpl.prompt); instructionRef.current?.focus(); }}><span className="workspace-quick-tag">{tpl.tag}</span><strong>{tpl.title}</strong><span>{tpl.description}</span></button>)}</div>}</div>}{showConfirmation && <WorkspaceConfirmationCard run={currentRun!} accountName={currentAccount?.displayName ?? '闲鱼账号 A'} confirmation={state.confirmation!} actionSubmitting={state.actionSubmitting} onConfirm={() => void controller.confirmRun()} onCancel={() => void controller.cancelRun()} />}{showOutbox && <WorkspaceOutboxPanel items={state.outbox} actionSubmitting={state.actionSubmitting} onRetry={() => void controller.retryRun()} />}</div><Form
                className={`workspace-composer workspace-composer-docked${isDraggingFile ? ' is-dragging' : ''}`}
                onSubmit={submitRun}
                onDragOver={(event) => {
                  if (event.dataTransfer?.types?.includes('Files')) {
                    event.preventDefault();
                    setIsDraggingFile(true);
                  }
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsDraggingFile(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setIsDraggingFile(false);
                  const files = Array.from(event.dataTransfer?.files ?? []);
                  if (files.length > 0) addAttachments(files);
                }}
              >
                {isDraggingFile && <div className="workspace-drop-overlay" aria-live="polite">松开鼠标即可上传图片或文档</div>}
                {pendingAttachments.length > 0 && <div className="workspace-inline-attachments" aria-label="待发送附件">
                  {pendingAttachments.map((attachment, index) => <div key={attachment.id} className={`workspace-inline-attachment workspace-inline-attachment-${attachment.kind}`}>
                    {attachment.kind === 'image'
                      ? <button className="workspace-inline-attachment-preview" type="button" aria-label={`预览待发送图片 ${index + 1}`} onClick={() => setAttachmentPreviewUrl(attachment.url)}><img src={attachment.url} alt="待发送图片缩略图" /></button>
                      : <div className="workspace-inline-document" title={attachment.file.name}><span aria-hidden="true">文档</span><strong>{attachment.file.name}</strong><small>{formatWorkspaceFileSize(attachment.file.size)}</small></div>}
                    <button className="workspace-attachment-remove" type="button" aria-label={`移除附件 ${index + 1}`} onClick={() => removeAttachment(attachment.id)}>×</button>
                  </div>)}
                </div>}
                <div className="workspace-composer-assist-row">
                  <div className="workspace-composer-tools">
                    <button type="button" className="workspace-tool-button" aria-label="上传文档和图片" title="上传图片或文档" onClick={() => attachmentInputRef.current?.click()}>+</button>
                    <span className="workspace-upload-hint">支持上传、拖拽图片/文档或直接粘贴截图</span>
                    <input ref={attachmentInputRef} className="workspace-file-input" type="file" accept="image/*,.pdf,.doc,.docx,.ppt,.pptx,.txt,.md,.csv,.json,.xls,.xlsx,.xml,.yaml,.yml" multiple onChange={(event) => { addAttachments(Array.from(event.target.files ?? [])); event.currentTarget.value = ''; }} />
                  </div>
                </div>
                <div className="workspace-composer-editor">
                  <textarea ref={instructionRef} value={instruction} onChange={(event) => { setInstruction(event.target.value); resizeComposerTextarea(event.currentTarget); }} onPaste={(event) => { const images = clipboardImageFiles(event.clipboardData); if (images.length === 0) return; event.preventDefault(); addAttachments(images); }} onKeyDown={(event) => { if (event.nativeEvent.isComposing) return; if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} maxLength={4000} disabled={(!isDraftMode && (!activeSession || activeSession.status !== 'active')) || composerBusy} placeholder={isWaitingConfirmation ? '输入补充或纠偏指令（发送后将取消当前待确认卡并按新指示继续）…' : isStreamingRun ? '输入纠偏或追加指令（发送后将中止当前步骤并按新指示继续）…' : '给 Agent 发消息…'} aria-label="Run 指令" />
                </div>
                <div className="workspace-composer-foot">
                  <div className="workspace-composer-shortcuts">
                    <span>{isWaitingConfirmation ? '可直接确认上方卡片，或输入消息纠偏 · Shift + Enter 换行' : isStreamingRun ? '运行中可随时发消息纠偏 · Shift + Enter 换行' : '按 Enter 发送 · Shift + Enter 换行'}</span>
                  </div>
                  <div className="workspace-composer-meta">
                    {isStreamingRun && <button type="button" className="workspace-stop-button" aria-label="停止当前任务" title="停止当前任务" disabled={state.actionSubmitting} onClick={cancelCurrentRun}><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.5" /></svg><span>停止</span></button>}
                    <WorkspaceSendButton submitting={state.submitting} disabled={(!instruction.trim() && pendingAttachments.length === 0) || (!isDraftMode && (!activeSession || activeSession.status !== 'active')) || composerBusy} />
                  </div>
                </div>
              </Form>{attachmentPreviewUrl && <div className="workspace-image-lightbox" role="dialog" aria-modal="true" aria-label="图片预览" onClick={() => setAttachmentPreviewUrl(null)}><div className="workspace-lightbox-content" onClick={(event) => event.stopPropagation()}><button className="workspace-lightbox-close" type="button" aria-label="关闭图片预览" onClick={() => setAttachmentPreviewUrl(null)}>×</button><img src={attachmentPreviewUrl} alt="待发送图片大图预览" /></div></div>}</section>
            </div>
          </div>
        </div>}
    {deleteTarget && <WorkspaceDeleteSessionModal session={deleteTarget} submitting={state.submitting} onClose={() => { if (!state.submitting) setDeleteTarget(null); }} onConfirm={() => { void controller.deleteSession(deleteTarget.id).then((result) => { if (result) setDeleteTarget(null); }); }} />}
  </section>;
}

export function WorkspaceSendButton({ submitting, disabled, cancellable = false, onCancel }: { submitting: boolean; disabled: boolean; cancellable?: boolean; onCancel?: () => void }) {
  return <button className={`workspace-send-round${submitting ? ' is-submitting' : ''}`} type={cancellable ? 'button' : 'submit'} aria-label={cancellable ? '取消当前任务' : submitting ? '提交中' : '发送'} disabled={cancellable ? false : disabled} onClick={cancellable ? onCancel : undefined}>
    {submitting
      ? <><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.5" /></svg><span>{cancellable ? '停止' : '处理中'}</span></>
      : <><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 14-7-4 14-3-6-7-1Z" /><path d="m12 13 3-8" /></svg><span>发送</span></>}
  </button>;
}

export function SessionRow({ session, active, running = false, unread = false, busy, onSwitch, onDelete }: { session: WorkspaceSessionVM; active: boolean; running?: boolean; unread?: boolean; busy: boolean; onSwitch: () => void; onDelete: () => void }) { const loadingLabel = session.titlePending && running ? '会话标题和任务处理中' : session.titlePending ? '正在生成会话标题' : '任务进行中'; const loadingClass = session.titlePending ? 'workspace-session-title-loading' : 'workspace-session-running-icon'; return <div className={`workspace-session-row ${active ? 'active' : ''} ${session.status === 'archived' ? 'archived' : ''}`}><button type="button" className="workspace-session-select" onClick={onSwitch} disabled={busy || session.status === 'archived'} aria-pressed={active}><span className="workspace-session-title"><span className="workspace-session-title-text">{session.title}</span><span className="workspace-session-title-status">{(session.titlePending || running) && <span className={loadingClass} role="img" aria-label={loadingLabel} title={loadingLabel} />}{unread && <span className="workspace-session-unread-dot" role="img" aria-label="有未读完成任务" title="有未读完成任务" />}</span></span>{(session.summary || session.status === 'archived') && <small>{session.summary ?? '已归档'}</small>}</button><button type="button" className="workspace-session-action" data-testid="workspace-session-delete" onClick={onDelete} disabled={busy} aria-label={`删除 ${session.title}`} title={`删除 ${session.title}`}><svg className="workspace-session-action-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 5h9M6 5V3.5h4V5m-5.5 0 .6 8h5.8l-.6-8M6.5 7.5v3m3-3v3" /></svg></button></div>; }


export function WorkspaceDeleteSessionModal({ session, submitting = false, onClose, onConfirm }: { session: WorkspaceSessionVM; submitting?: boolean; onClose: () => void; onConfirm: () => void }) {
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (!submitting && event.target === event.currentTarget) onClose(); }}>
    <section className="modal-card workspace-delete-modal card" role="dialog" aria-modal="true" aria-labelledby="workspace-delete-title" aria-describedby="workspace-delete-description" data-testid="workspace-delete-confirm-modal">
      <header className="modal-head">
        <div><p className="eyebrow">Workspace</p><h2 id="workspace-delete-title">删除会话</h2><p id="workspace-delete-description">请确认是否删除“{session.title}”。删除后不可恢复。</p></div>
        <button className="icon-button" type="button" aria-label="关闭删除会话弹窗" onClick={onClose} disabled={submitting}>×</button>
      </header>
      <div className="workspace-delete-summary"><strong>{session.title}</strong><span>{session.summary ?? '会话消息、执行记录和确认记录将一并删除。'}</span></div>
      <footer className="modal-actions"><button className="btn ghost" type="button" data-testid="workspace-delete-cancel" onClick={onClose} disabled={submitting}>取消</button><button className="btn danger" type="button" data-testid="workspace-delete-confirm" onClick={onConfirm} disabled={submitting}>{submitting ? '删除中…' : '确认删除'}</button></footer>
    </section>
  </div>;
}

export function MessageStream({ messages, expandedTrace, onToggleTrace }: { messages: WorkspaceMessageVM[]; expandedTrace?: string | null; onToggleTrace?: (id: string) => void }) {
  const visibleMessages = messages.filter(isVisibleWorkspaceActivity);
  const activityItems = buildWorkspaceActivityItems(visibleMessages);
  return <div className="workspace-message-list">
    {activityItems.map((item) => item.kind === 'summary'
      ? <ExecutionSummaryView key={item.id} item={item} />
      : item.kind === 'tool'
        ? <ToolEventView key={item.id} item={item} expanded={expandedTrace === item.id} onToggle={() => onToggleTrace?.(item.id)} />
        : <MessageBubble key={item.message.id} message={item.message} />)}
  </div>;
}

function isVisibleWorkspaceActivity(message: WorkspaceMessageVM): boolean {
  if (message.content.trimStart().startsWith('[WORKSPACE_PLAN]')) return false;
  if (message.type !== 'reasoning_summary') return true;
  if (message.eventType === 'reasoning.delta') return false;
  return !['模型原生推理', '执行 Workspace 任务', '执行计划'].includes(message.summary ?? '') && !isLowSignalSummary(message);
}

function ExecutionSummaryView({ item }: { item: Extract<WorkspaceActivityItem, { kind: 'summary' }> }) {
  return <article className="workspace-activity-summary" data-testid="workspace-activity-summary">
    <p>{item.text}</p>
  </article>;
}

function ToolEventView({ item, expanded, onToggle }: { item: Extract<WorkspaceActivityItem, { kind: 'tool' }>; expanded: boolean; onToggle: () => void }) {
  const icon = workspaceToolActionIcon(item.message);
  const detailMessages = item.messages.filter(isMeaningfulToolDetail);
  const canExpand = detailMessages.length > 0;
  const showLabel = shouldDisplayToolActionLabel(item.label, canExpand);
  const accessibleLabel = showLabel ? item.label : '工具动作';
  if (!showLabel && !canExpand) return null;
  return <article className="workspace-activity-action" data-testid="workspace-activity-action" data-tool-name={item.message.title}>
    <button type="button" className="workspace-activity-action-toggle" onClick={canExpand ? onToggle : undefined} aria-expanded={canExpand ? expanded : undefined} aria-label={`${accessibleLabel}${canExpand ? (expanded ? '，收起工具详情' : '，展开工具详情') : ''}`}>
      <span className={`workspace-activity-action-icon workspace-activity-action-icon-${icon}`} aria-hidden="true">
        {icon === 'edit'
          ? <svg viewBox="0 0 16 16" focusable="false"><path d="m3.25 11.75-.5 1.5 1.5-.5 7.9-7.9-1-1-7.9 7.9Z" /><path d="m10.55 3.15 1-1 1.3 1.3-1 1" /></svg>
          : icon === 'search'
            ? <svg viewBox="0 0 16 16" focusable="false"><circle cx="6.75" cy="6.75" r="3.5" /><path d="m9.4 9.4 3.1 3.1" /></svg>
            : icon === 'read'
              ? <svg viewBox="0 0 16 16" focusable="false"><rect x="3" y="2.75" width="10" height="10.5" rx="1" /><path d="M5.25 5.5h5.5M5.25 8h5.5M5.25 10.5h3.5" /></svg>
              : <svg viewBox="0 0 16 16" focusable="false"><path d="m4 4.5 3 3-3 3" /><path d="M8.5 10.5h3.5" /></svg>}
      </span>
      {showLabel && <span className="workspace-activity-action-label">{item.label}</span>}
      {canExpand && <span className="workspace-activity-action-control">
        <span>{expanded ? '收起' : '展开'}</span>
        <svg className={`workspace-activity-action-chevron${expanded ? ' is-expanded' : ''}`} viewBox="0 0 12 12" focusable="false" aria-hidden="true">
          <path d={expanded ? 'M2.5 4 6 7.5 9.5 4' : 'M4 2.5 7.5 6 4 9.5'} vectorEffect="non-scaling-stroke" />
        </svg>
      </span>}
    </button>
    {expanded && canExpand && <div className="workspace-activity-action-details" data-testid="workspace-activity-action-details">
      {detailMessages.map((message) => <div className="workspace-activity-action-detail" key={message.id}>
        <strong>{message.title}</strong>
        <pre>{formatToolEventContent(message.content)}</pre>
      </div>)}
    </div>}
  </article>;
}
export function formatToolEventContent(content: string): string {
  const chunks = extractJsonChunks(content);
  if (!chunks.length) {
    try { return JSON.stringify(JSON.parse(content.trim()), null, 2); } catch { return content; }
  }
  let cursor = 0;
  const parts: string[] = [];
  for (const chunk of chunks) {
    const prefix = content.slice(cursor, chunk.start).trim();
    if (prefix) parts.push(prefix);
    parts.push(JSON.stringify(chunk.value, null, 2));
    cursor = chunk.end;
  }
  const suffix = content.slice(cursor).trim();
  if (suffix) parts.push(suffix);
  return parts.join('\n\n');
}
function extractJsonChunks(content: string): Array<{ start: number; end: number; value: unknown }> {
  const chunks: Array<{ start: number; end: number; value: unknown }> = [];
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] !== '{' && content[index] !== '[') continue;
    const end = findJsonEnd(content, index);
    if (end === -1) continue;
    const candidate = content.slice(index, end);
    try {
      const value = JSON.parse(candidate) as unknown;
      chunks.push({ start: index, end, value });
      index = end - 1;
    } catch {
      // Keep scanning; a brace in plain text is not necessarily JSON.
    }
  }
  return chunks;
}
function findJsonEnd(content: string, start: number): number {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let index = start; index < content.length; index += 1) {
    const character = content[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') { inString = true; continue; }
    if (character === '{' || character === '[') stack.push(character);
    else if (character === '}' || character === ']') {
      const opening = stack.at(-1);
      if ((character === '}' && opening !== '{') || (character === ']' && opening !== '[')) return -1;
      stack.pop();
      if (!stack.length) return index + 1;
    }
  }
  return -1;
}
function MessageBubble({ message }: { message: WorkspaceMessageVM }) {
  if (message.type === 'user_message') return <article className="workspace-message workspace-message-user"><div className="workspace-message-content"><MarkdownContent className="workspace-markdown" content={message.content} /></div></article>;
  if (message.type === 'final_answer') {
    const streaming = message.eventType === 'assistant.delta' && message.status === 'running';
    return <article className={`workspace-message workspace-message-final ${streaming ? 'is-streaming' : ''} ${message.status && statusTone(message.status) === 'danger' ? 'is-error' : ''}`}><div className="workspace-message-content"><MarkdownContent className="workspace-markdown" content={message.content} /></div></article>;
  }
  return <article className="workspace-message workspace-message-assistant"><div className="workspace-message-content"><MarkdownContent className="workspace-markdown" content={message.content} /></div></article>;
}
export function WorkspaceConfirmationCard({ run, accountName, confirmation, actionSubmitting, onConfirm, onCancel }: { run: WorkspaceRunVM; accountName: string; confirmation: WorkspaceConfirmationVM; actionSubmitting: boolean; onConfirm: () => void; onCancel: () => void }) {
  const manifest = confirmation.manifest;
  const isCouponCreate = confirmation.action === 'coupon_create';
  const isAgentSettingsUpdate = confirmation.action === 'agent_settings_update';
  const isAutomationUpdate = confirmation.action === 'product_automation_update';
  const isBatchWrite = confirmation.action === 'workspace_batch_write';
  const batchItems = isBatchWrite && Array.isArray(manifest.items)
    ? manifest.items.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    : [];
  const displayTitle = textValue(manifest.displayTitle);
  const displaySummary = textValue(manifest.displaySummary);
  const productTitle = textValue(manifest.productTitle) ?? inferProductTitleFromInstruction(run.instructionSummary);
  const automationChanges = readAutomationChanges(manifest.automationChanges);
  const automationPreviewReady = !isAutomationUpdate || (Boolean(productTitle) && automationChanges.length > 0);
  const detailRows = isBatchWrite
    ? [
        ['变更数量', `共 ${batchItems.length || Number(manifest.itemCount ?? 0)} 项受控变更（按顺序执行）`],
        ...batchItems.map((item, idx) => [
          `第 ${Number(item.index ?? idx + 1)} 项`,
          `${textValue(item.title) ?? textValue(item.action) ?? '受控变更'}：${textValue(item.summary) ?? '待确认执行'}`,
        ]),
      ]
    : isCouponCreate
    ? [['卡券名称', String(manifest.label ?? manifest.title ?? '未解析')], ['卡券类型', purposeLabel(String(manifest.purpose ?? ''))], ['内容状态', manifest.configured === true ? '已解析，可创建' : '未配置，确认后仍会校验'], ['正文长度', manifest.contentLength !== undefined ? `${String(manifest.contentLength)} 字符` : '—'], ['数据条数', String(manifest.itemCount ?? 0)], ...(manifest.purpose === 'api' ? [['接口地址', String(manifest.apiUrl ?? '未配置')], ['请求方法', String(manifest.apiMethod ?? 'GET')], ['超时', manifest.apiTimeout !== undefined ? `${String(manifest.apiTimeout)} 秒` : '默认'], ['请求头/参数', `${manifest.apiHeadersConfigured === true ? '已配置' : '未配置'} / ${manifest.apiParamsConfigured === true ? '已配置' : '未配置'}`], ['响应字段', String(manifest.responseField ?? '未配置')]] : []), ...(manifest.purpose === 'image' || (typeof manifest.imageCount === 'number' && manifest.imageCount > 0) ? [['图片配置', `${String(manifest.imageCount ?? 0)} 张`]] : [])]
    : isAgentSettingsUpdate
      ? [['变更字段', Array.isArray(manifest.changedFields) ? manifest.changedFields.map((value) => agentFieldLabel(String(value))).join('、') : '未解析'], ['当前版本', `v${String(manifest.expectedVersion ?? 0)}`]]
      : isAutomationUpdate
        ? [['商品', productTitle ?? '商品标题获取失败'], ['变更规则', automationChanges.length ? automationChanges.map((change) => change.label).join('、') : humanizeRuleFields(manifest.fields)], ['变更内容', automationChanges.length ? automationChanges.map((change) => `${change.label}：${change.before} → ${change.after}`).join('\n') : '未生成可确认的前后状态预览'], ['当前版本', manifest.expectedConfigVersion !== undefined ? `v${String(manifest.expectedConfigVersion)}` : '版本信息获取失败']]
        : buildReadableConfirmationRows(confirmation.action, manifest, displaySummary);
  const heading = isBatchWrite ? (displayTitle ?? `批量变更确认（${batchItems.length || Number(manifest.itemCount ?? 0)} 项）`) : isAutomationUpdate ? '商品自动化规则变更 · 需要管理员确认' : isCouponCreate ? '新建卡券批次' : isAgentSettingsUpdate ? '更新自动回复配置' : (displayTitle ?? '确认写入操作');
  const description = isBatchWrite
    ? `确认后将在「${accountName}」下按顺序一次性执行以下 ${batchItems.length || Number(manifest.itemCount ?? 0)} 项受控变更，敏感正文已脱敏。`
    : isAutomationUpdate
    ? automationPreviewReady ? `${displaySummary ?? `将在 ${accountName} 下更新商品“${productTitle}”的自动化规则`}，确认后立即生效。` : `系统未获取到商品“${productTitle ?? '当前请求中的商品'}”的完整自动化配置，暂不能确认，请重新生成预览。`
    : isCouponCreate
      ? `将在「${accountName}」下创建卡券批次，正文内容已脱敏保护。`
      : isAgentSettingsUpdate
        ? `将更新「${accountName}」的自动回复 Agent 配置，Prompt 与凭证已脱敏。`
        : confirmation.action === 'coupon_update'
          ? `确认后将按以下变更项更新「${accountName}」中的卡券批次，未涉及字段保持不变。`
          : `${humanizeConfirmationSummary(displaySummary) ?? `确认后将在「${accountName}」下执行此写入操作`}。`;
  const riskLabel = isBatchWrite ? '批量写入' : isAutomationUpdate ? '商品规则' : isCouponCreate || confirmation.action.startsWith('coupon_') ? '卡券写入' : isAgentSettingsUpdate ? '配置写入' : '受控写入';
  const showDiffSection = isAutomationUpdate;
  return <section className="workspace-confirmation-card" data-testid="workspace-confirmation-card">
    <div className="workspace-confirmation-head">
      <div className="workspace-confirmation-title-group">
        <span className="workspace-confirmation-dot" aria-hidden="true" />
        <div>
          <h3>{heading}</h3>
          <p>{description}</p>
        </div>
      </div>
      <span className="workspace-confirmation-badge">{riskLabel}</span>
    </div>
    <dl className="workspace-confirmation-params" data-testid="workspace-confirmation-params">
      {detailRows.map(([key, value]) => <div key={key} className="workspace-confirmation-row"><dt>{key}</dt><dd>{value}</dd></div>)}
    </dl>
    {showDiffSection && <div className="workspace-confirmation-diff">
      <div className="workspace-confirmation-diff-col">
        <small>当前状态</small>
        <strong>{automationChanges.length ? automationChanges.map((change) => `${change.label}：${change.before}`).join('\n') : '未生成当前配置预览，暂不能确认'}</strong>
      </div>
      <div className="workspace-confirmation-diff-col is-target">
        <small>确认后</small>
        <strong>{automationChanges.length ? automationChanges.map((change) => `${change.label}：${change.after}`).join('\n') : '未生成目标配置预览，暂不能确认'}</strong>
      </div>
    </div>}
    <div className="workspace-confirmation-footer">
      <div className="workspace-confirmation-meta">
        <span>有效期至 {formatTime(confirmation.expiresAt)}</span>
        <span aria-hidden="true">·</span>
        <span>幂等保护</span>
      </div>
      <div className="workspace-confirmation-actions">
        <Button variant="ghost" type="button" onClick={onCancel} disabled={actionSubmitting || confirmation.status !== 'active'} data-testid="workspace-confirm-cancel">取消</Button>
        <Button variant="primary" type="button" onClick={onConfirm} disabled={actionSubmitting || confirmation.status !== 'active' || !automationPreviewReady} data-testid="workspace-confirm-continue">{actionSubmitting ? '执行中…' : '确认执行'}</Button>
      </div>
    </div>
  </section>;
}
function purposeLabel(value: string): string { const label = ({ text: '固定文字', data: '批量数据', api: 'API 接口', image: '图片' } as Record<string, string>)[value]; return label ?? value ?? '未解析'; }
function textValue(value: unknown): string | undefined { return typeof value === 'string' && value.trim() ? value.trim() : undefined; }
function readAutomationChanges(value: unknown): Array<{ key: string; label: string; before: string; after: string }> {
  const explicit = Array.isArray(value)
    ? value.filter(isRecord).map((item) => ({ key: textValue(item.key), label: textValue(item.label) ?? textValue(item.key), before: textValue(item.before), after: textValue(item.after) })).filter((item): item is { key: string; label: string; before: string; after: string } => Boolean(item.key && item.label && item.before && item.after))
    : [];
  return explicit;
}
function inferProductTitleFromInstruction(instruction: string): string | undefined {
  const match = instruction.match(/(?:为|给)\s*[“"']?(.+?)[”"']?\s*(?:设置|配置|更新|修改|开启|启用|启动|关闭|停用|禁用)/i);
  const value = match?.[1]?.replace(/[，,；;:：]+$/g, '').trim();
  return value && !/^(?:商品|当前商品|自动化规则|自动发货)$/i.test(value) ? value : undefined;
}
function humanizeRuleFields(value: unknown): string { if (!Array.isArray(value)) return '未解析'; const labels: Record<string, string> = { paidAutoDelivery: '付费自动发货', unpaidAutoReprice: '未付款自动改价', reviewGift: '评价赠品', reviewReminder: '好评提醒' }; return value.map((item) => labels[String(item)] ?? String(item)).join('、') || '未解析'; }
function agentFieldLabel(value: string): string { const labels: Record<string, string> = { enabled: '自动回复开关', maxLoops: '最大循环次数', maxToolCalls: '工具调用上限', toolTimeoutSeconds: '工具超时（秒）', totalTimeoutSeconds: '总超时（秒）', replySegmentDelaySeconds: '分段发送间隔（秒）', toolTimeoutMs: '工具超时（旧毫秒字段）', totalTimeoutMs: '总超时（旧毫秒字段）', replySegmentDelayMs: '分段发送间隔（旧毫秒字段）', maxHistory: '上下文历史条数', maxReplyLength: '最大回复长度', sendDelaySeconds: '接管等待时间', sendMode: '发送模式' }; return labels[value] ?? value; }
function buildReadableConfirmationRows(action: WorkspaceConfirmationVM['action'], manifest: Record<string, unknown>, displaySummary?: string): Array<[string, string]> {
  const fields = Array.isArray(manifest.fields) ? manifest.fields : Array.isArray(manifest.changedFields) ? manifest.changedFields : undefined;
  if (action === 'product_publish') return [['商品', textValue(manifest.title) ?? '当前商品'], ['当前状态', productStatusLabel(String(manifest.status ?? '未知'))], ['售价', typeof manifest.priceMinor === 'number' ? formatMinorMoney(manifest.priceMinor) : '未设置']];
  if (action === 'product_update') return [['商品', textValue(manifest.productTitle) ?? textValue(manifest.title) ?? '当前商品'], ['变更字段', fields?.map((value) => productFieldLabel(String(value))).join('、') || '按确认内容更新']];
  if (action === 'product_knowledge_update') return [['商品', textValue(manifest.productTitle) ?? '当前商品'], ['更新方式', textValue(manifest.mode) === 'optimize' ? '优化现有知识库' : textValue(manifest.mode) === 'append' ? '追加知识内容' : '替换知识库']];
  if (action === 'order_deliver' || action === 'order_retry' || action === 'order_cancel') {
    const rows: Array<[string, string]> = [['订单号', textValue(manifest.orderNo) ?? '未解析'], ['动作', action === 'order_deliver' ? '执行发货' : action === 'order_retry' ? '重试发货' : '取消发货']];
    const deliveryType = textValue(manifest.deliveryType);
    if (deliveryType) rows.push(['交付方式', deliveryTypeLabel(deliveryType)]);
    return rows;
  }
  if (action.startsWith('coupon_')) {
    const batchLabel = textValue(manifest.batchLabel);
    const batchSeq = textValue(manifest.batchSequenceId);
    const batchId = textValue(manifest.batchId);
    const shortBatchRef = batchSeq ?? (batchId && batchId.length > 16 ? `${batchId.slice(0, 8)}…${batchId.slice(-4)}` : batchId);
    const couponDisplay = batchLabel ? `${batchLabel}${shortBatchRef ? `（编号 ${shortBatchRef}）` : ''}` : (shortBatchRef ? `卡券批次 ${shortBatchRef}` : '当前卡券');
    const rows: Array<[string, string]> = [['操作类型', couponActionLabel(action)], ['目标卡券', couponDisplay]];
    if (fields?.length) {
      const labels = fields.map((value) => couponFieldLabel(String(value)));
      const imageCount = typeof manifest.imageCount === 'number' && manifest.imageCount > 0 ? manifest.imageCount : 0;
      const formatted = labels.map((label) => (label === '图片配置' && imageCount > 0 ? `图片配置（${imageCount} 张）` : label));
      rows.push(['变更内容', formatted.join('、')]);
    }
    const productTitle = textValue(manifest.productTitle);
    const productId = textValue(manifest.productId);
    if (productTitle) rows.push(['关联商品', productTitle]);
    else if (productId) rows.push(['关联商品', '当前目标商品']);
    return rows;
  }
  if (action === 'model_settings_update') return [['服务商', textValue(manifest.provider) ?? '当前配置'], ['模型', textValue(manifest.model) ?? '未指定'], ['角色', textValue(manifest.role) ?? 'primary']];
  if (action === 'product_sync') return [['操作', '同步闲鱼商品列表'], ['作用范围', '当前已选账号']];
  if (action === 'order_refresh') return [['操作', '刷新闲鱼订单列表'], ['作用范围', '当前已选账号']];
  if (action === 'account_login_recovery') return [['操作', '创建账号重新授权 / 扫码恢复会话'], ['作用范围', '当前已选账号']];
  if (action === 'message_send') return [['买家会话', textValue(manifest.conversationId) ?? '未指定'], ['回复内容预览', textValue(manifest.preview) ?? '受控人工回复']];
  return [['变更内容', displaySummary ?? '已准备一项受控变更']];
}
function humanizeConfirmationSummary(summary?: string): string | undefined {
  if (!summary) return undefined;
  return summary.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, (id) => `${id.slice(0, 8)}…${id.slice(-4)}`);
}
function couponFieldLabel(value: string): string {
  const labels: Record<string, string> = {
    label: '卡券名称',
    purpose: '卡券类型',
    status: '启用状态',
    'metadata.textContent': '卡券正文',
    'metadata.description': '备注信息',
    'metadata.delaySeconds': '延时发货',
    'metadata.useNoLogisticsForm': '无需邮寄凭证',
    'metadata.dataContent': '批量数据',
    'metadata.apiConfig': 'API 配置',
    'metadata.imageUrls': '图片配置',
  };
  return labels[value] ?? value;
}
function productFieldLabel(value: string): string { return ({ title: '商品标题', description: '商品描述', categoryCode: '商品分类', defaultReplyTemplate: '默认回复', priceMinor: '商品价格' } as Record<string, string>)[value] ?? value; }
function productStatusLabel(value: string): string { return ({ draft: '草稿', ready: '待发布', publishing: '发布中', published: '已发布', failed: '发布失败', archived: '已归档' } as Record<string, string>)[value] ?? value; }
function deliveryTypeLabel(value: string): string { return ({ manual: '人工发货', no_logistics: '免物流', coupon_only: '仅发卡券', mixed: '混合交付' } as Record<string, string>)[value] ?? value; }
function couponActionLabel(action: string): string { return ({ coupon_create: '新建卡券', coupon_update: '更新卡券', coupon_enable: '启用卡券', coupon_disable: '停用卡券', coupon_bind: '绑定商品', coupon_unbind: '解除商品绑定', coupon_void: '作废卡券', coupon_copy: '复制卡券' } as Record<string, string>)[action] ?? '更新卡券'; }
function formatMinorMoney(value: number): string { return `¥${(value / 100).toFixed(2)}`; }
function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function formatManifestValue(value: unknown): string { if (Array.isArray(value)) return value.join('、'); if (value && typeof value === 'object') return '[已结构化]'; return String(value ?? '未指定'); }
function WorkspaceOutboxPanel({ items, actionSubmitting, onRetry }: { items: WorkspaceOutboxVM[]; actionSubmitting: boolean; onRetry: () => void }) { const item = items[items.length - 1]; if (!item) return null; const label = item.status === 'pending' ? '已进入执行队列' : item.status === 'processing' ? '执行中' : item.status === 'retryable' ? '等待重试' : item.status === 'dead_lettered' ? '需要人工恢复' : item.status === 'succeeded' ? '已完成' : '结果未知'; const resultSummary = formatOutboxResult(item.result); return <section className="workspace-outbox-panel" data-testid="workspace-outbox-panel"><div><strong>Outbox 结果</strong><span>{label} · attempt {item.attempt}</span>{resultSummary && <small data-testid="workspace-outbox-result">{resultSummary}</small>}</div>{(item.status === 'retryable' || item.status === 'dead_lettered') && <button className="btn ghost" type="button" onClick={onRetry} disabled={actionSubmitting} data-testid="workspace-outbox-retry">重试</button>}{item.externalOutcome === 'unknown' && <small>外部结果未知，请先查询或人工恢复，系统不会盲目重放。</small>}</section>; }
function formatOutboxResult(result?: Record<string, unknown>): string | undefined { if (!result) return undefined; const product = result.product && typeof result.product === 'object' && !Array.isArray(result.product) ? result.product as Record<string, unknown> : undefined; const title = typeof product?.title === 'string' ? product.title : undefined; const version = typeof result.configVersion === 'number' ? `v${result.configVersion}` : undefined; if (title && version) return `落库确认：${title} · 自动化规则 ${version}${result.persisted === true ? ' · 已回读校验' : ''}`; if (version) return `落库确认：配置 ${version}${result.persisted === true ? ' · 已回读校验' : ''}`; return result.persisted === true ? '落库确认：已回读校验' : undefined; }
function WorkspaceState({ title, message, action, compact = false }: { title: string; message: string; action?: ReactNode; compact?: boolean }) { return <div className={`workspace-state ${compact ? 'compact' : ''}`}><strong>{title}</strong><span>{message}</span>{action}</div>; }

function WorkspaceConversationLoading() {
  return <div className="workspace-state workspace-conversation-loading compact" role="status" aria-live="polite"><span className="workspace-detail-spinner" aria-hidden="true" /><strong>正在加载会话详情</strong><span>正在读取会话消息和执行记录…</span></div>;
}
