import nodemailer from 'nodemailer';
import { ServiceError } from './services.js';

export const providers = {
  'qq.com': 'smtp.qq.com',
  '163.com': 'smtp.163.com',
  '126.com': 'smtp.126.com',
  'gmail.com': 'smtp.gmail.com',
} as const;
export type Channel = 'wechat' | 'email';
export interface Preferences {
  wechat: boolean;
  email: boolean;
  token: string;
  sender: string;
  recipient: string;
  password: string;
}
export const defaults: Preferences = {
  wechat: false,
  email: false,
  token: '',
  sender: '',
  recipient: '',
  password: '',
};
const address = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
export function preferences(body: Record<string, unknown>, old: Preferences): Preferences {
  const field = (key: string) => (typeof body[key] === 'string' ? body[key].trim() : '');
  if (typeof body.wechat !== 'boolean' || typeof body.email !== 'boolean')
    throw new ServiceError(422, 'INVALID_CHANNEL', '请选择通知渠道');
  const next = { ...defaults, wechat: body.wechat, email: body.email };
  if (next.wechat) {
    next.token = field('token') || old.token;
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(next.token))
      throw new ServiceError(422, 'INVALID_TOKEN', '请填写有效的 PushPlus Token');
  }
  if (next.email) {
    next.sender = field('sender').toLowerCase();
    next.recipient = field('recipient');
    next.password = field('password') || (next.sender === old.sender ? old.password : '');
    if (
      ![next.sender, next.recipient].every((v) => v.length <= 254 && address.test(v)) ||
      !Object.hasOwn(providers, next.sender.split('@')[1]) ||
      !next.password ||
      next.password.length > 256
    )
      throw new ServiceError(
        422,
        'INVALID_MAIL',
        '请检查发件邮箱、收件邮箱和 SMTP 授权码。更换发件邮箱需重新填写授权码。',
      );
  }
  return next;
}
export const titles = {
  breakout: '发现热门商品', price: '竞品价格变动',
  offline: '消息连接已断开',
  expired: '授权已过期，请重新登录',
  verification: '需要安全验证',
  recovered: '消息连接已恢复',
  reminder: '账号异常仍未处理',
  test: '通知测试',
};
export async function sendNotification(
  p: Preferences,
  channel: Channel,
  event: keyof typeof titles,
  name: string,
  date: Date,
  message?: string,
) {
  const title = 'FishAgent · ' + titles[event];
  const content = [
    name.replace(/[\r\n]/g, ' ').slice(0, 48),
    titles[event],
    date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) + '（北京时间）',
    message || (event === 'test' ? '收到此消息表示通知渠道可用。' : '请在 FishAgent 账号管理中查看详情。'),
  ].join('\n');
  if (channel === 'wechat') {
    const response = await fetch('https://www.pushplus.plus/send', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: p.token, title, content, template: 'txt', channel: 'wechat' }),
    });
    if (!response.ok || ((await response.json()) as { code: number }).code !== 200)
      throw new Error('PUSH_REJECTED');
    return;
  }
  const host = providers[p.sender.split('@')[1] as keyof typeof providers];
  if (!host) throw new Error('INVALID_PROVIDER');
  const mail = nodemailer.createTransport({
    host,
    port: 465,
    secure: true,
    auth: { user: p.sender, pass: p.password },
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 6000,
    dnsTimeout: 4000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    await mail.sendMail({ from: p.sender, to: p.recipient, subject: title, text: content });
  } finally {
    mail.close();
  }
}
