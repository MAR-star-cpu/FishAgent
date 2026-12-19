import { useEffect, useState } from 'react';
import type { createHttpClient } from '../../../api/http';
import './notifications.css';

export type NotificationTransport = Pick<ReturnType<typeof createHttpClient>, 'get' | 'post'>;
const channels = { wechat: '微信', email: '邮件' };
const events = {
  test: '测试通知',
  offline: '消息掉线',
  expired: '授权过期',
  verification: '需要安全验证',
  recovered: '连接恢复',
  breakout: '爆款提醒', price: '竞品变价',
  reminder: '异常持续',
};
const statuses = { queued: '等待发送', accepted: '服务已受理', failed: '发送失败', cancelled: '已取消' };
type Channel = keyof typeof channels;
interface Settings {
  revision: number;
  wechat: boolean;
  email: boolean;
  sender: string;
  recipient: string;
  history: Array<{
    id: string;
    event: keyof typeof events;
    channel: Channel;
    status: keyof typeof statuses;
    attempts: number;
    createdAt: string;
  }>;
}
type Response = { data: Settings };
export function NotificationPanel({
  api,
  accountId,
  name,
}: {
  api?: NotificationTransport;
  accountId: string;
  name?: string;
}) {
  const path = '/api/v1/accounts/' + encodeURIComponent(accountId) + '/notifications';
  const [saved, setSaved] = useState<Settings>();
  const [form, setForm] = useState<Settings>();
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    if (!api) {
      setError('通知服务不可用');
      return;
    }
    void api
      .get<Response>(path)
      .then(({ data }) => {
        if (active) {
          setSaved(data);
          setForm(data);
        }
      })
      .catch((e) => {
        if (active) setError(e.message || '读取失败');
      });
    return () => {
      active = false;
    };
  }, [api, path, reload]);
  useEffect(() => {
    if (!api || !saved || busy) return;
    let active = true;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void api
        .get<Response>(path)
        .then(({ data }) => {
          if (!active) return;
          if (data.revision !== saved.revision) setError('配置已在其他窗口更改，请刷新页面。');
          else setSaved((prev) => prev && { ...prev, history: data.history });
        })
        .catch(() => {
          if (active) setError('通知记录刷新失败，请刷新页面。');
        });
    }, 10000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [api, path, saved?.revision, busy]);
  async function submit(channel?: Channel) {
    if (!api || busy || !form) return;
    setBusy(true);
    setError('');
    setNote('');
    try {
      const { wechat, email, sender, recipient, revision } = form;
      const body = channel
        ? { action: 'test', channel, revision }
        : { action: 'save', revision, wechat, email, sender, recipient, password, token };
      const { data } = await api.post<Response>(path, body, {
        headers: { 'Idempotency-Key': 'notice-' + crypto.getRandomValues(new Uint32Array(4)).join('-') },
      });
      setSaved(data);
      setForm(data);
      setPassword('');
      setToken('');
      setNote(channel ? '测试已排队，请在下方查看进度，并核对手机或邮箱。' : '通知设置已保存。');
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }
  if (!form || !saved)
    return (
      <section className="card settings-state">
        {error || '正在读取通知设置…'}
        {error && (
          <button className="btn" onClick={() => setReload((v) => v + 1)}>
            重试
          </button>
        )}
      </section>
    );
  const dirty =
    !!token ||
    !!password ||
    (['wechat', 'email', 'sender', 'recipient'] as const).some((k) => form[k] !== saved[k]);
  return (
    <section className="notification-panel">
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2>消息通知</h2>
        <p>当前账号 · {name || '闲鱼账号'}</p>
        <p>
          掉线持续 1 分钟后提醒，授权过期或需要验证时立即提醒。异常持续 15
          分钟再提醒一次，连接稳定恢复后通知。
        </p>
        {(['wechat', 'email'] as const).map((c) => (
          <fieldset disabled={busy} key={c}>
            <div className="notice-row">
              <label>
                <input
                  type="checkbox"
                  checked={form[c]}
                  onChange={(e) => {
                    setForm({ ...form, [c]: e.target.checked });
                    setNote('');
                  }}
                />{' '}
                {c === 'wechat' ? '微信 · PushPlus' : '邮件 · SMTP'}
              </label>
              <button
                type="button"
                className="btn"
                disabled={dirty || !saved[c]}
                onClick={() => void submit(c)}
              >
                测试{channels[c]}
              </button>
            </div>
            {form[c] &&
              (c === 'wechat' ? (
                <>
                  <p>关注并绑定 PushPlus 服务号。启用后，账号昵称、异常类型与时间会发送至 PushPlus。</p>
                  <label>
                    PushPlus Token
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={token}
                      required={!saved.wechat}
                      placeholder={saved.wechat ? '已保存，留空保留' : '输入个人 Token'}
                      onChange={(e) => setToken(e.target.value)}
                    />
                  </label>
                </>
              ) : (
                <div className="notice-fields">
                  <label>
                    发件邮箱
                    <input
                      type="email"
                      required
                      placeholder="QQ、163、126 或 Gmail"
                      value={form.sender}
                      onChange={(e) => setForm({ ...form, sender: e.target.value })}
                    />
                  </label>
                  <label>
                    SMTP 授权码
                    <input
                      type="password"
                      autoComplete="new-password"
                      required={!saved.email || saved.sender !== form.sender}
                      placeholder={
                        saved.email && form.sender === saved.sender
                          ? '已保存，留空保留'
                          : '使用授权码或应用专用密码'
                      }
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </label>
                  <label>
                    收件邮箱
                    <input
                      type="email"
                      required
                      value={form.recipient}
                      onChange={(e) => setForm({ ...form, recipient: e.target.value })}
                    />
                  </label>
                </div>
              ))}
          </fieldset>
        ))}
        <div className="notice-row">
          <p>请先保存再测试。关闭渠道并保存会清除对应凭证。</p>
          <button className="btn btn-primary" disabled={busy || !dirty}>
            {busy ? '处理中…' : '保存设置'}
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {note && !dirty && <p role="status">{note}</p>}
      </form>
      <article className="card">
        <h2>最近通知</h2>
        <p>每 10 秒刷新。服务受理后，实际送达请以微信或邮箱为准。</p>
        {!saved.history.length && <p>暂无记录，保存后可发送测试通知。</p>}
        {saved.history.map((j) => (
          <div className="notice-row notice-log" key={j.id}>
            <div>
              {channels[j.channel]} · {events[j.event]}
              <p>{new Date(j.createdAt).toLocaleString('zh-CN')}</p>
            </div>
            <span data-state={j.status}>
              {statuses[j.status]}
              {j.attempts > 0 && ' · ' + j.attempts + ' 次'}
            </span>
          </div>
        ))}
      </article>
    </section>
  );
}
