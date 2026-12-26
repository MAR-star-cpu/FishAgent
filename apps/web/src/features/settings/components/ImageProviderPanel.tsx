import { useEffect, useState } from 'react';
import { Button } from '../../../shared/ui/Button';
import { InputField } from '../../../shared/ui/InputField';
import type { ImageProviderConfigVM, ImageProviderSettingsApi } from '../image-provider-api';

/**
 * Stage 6 M2 — image provider settings panel (settings → 模型 tab, under
 * the text provider panel). One OpenAI-compatible image config per account
 * (baseUrl + apiKey + model), decoupled from the text provider. The secret
 * is never echoed back: the form only ever sends a new key, and the saved
 * view shows a masked hint.
 *
 * Empty state is explicit: with no image model configured, auto-listing
 * still works (copy + own photos), and the draft warns "未配置图片模型，
 * 请先配置或上传自己的图片" instead of failing silently.
 */
export function ImageProviderPanel(props: { accountId: string; accountName?: string; api: ImageProviderSettingsApi }) {
  const { api, accountId } = props;
  const [config, setConfig] = useState<ImageProviderConfigVM | null>(null);
  const [loading, setLoading] = useState(true);
  const [provider, setProvider] = useState('openai-compatible');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [timeoutMs, setTimeoutMs] = useState('60');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    setLoading(true);
    setError(null);
    setNotice(null);
    setTestResult(null);
    void (async () => {
      try {
        const loaded = await api.get(accountId);
        if (stopped) return;
        setConfig(loaded.config);
        if (loaded.config) {
          setProvider(loaded.config.provider);
          setBaseUrl(loaded.config.baseUrl);
          setModel(loaded.config.model);
          setTimeoutMs(String(Math.round(loaded.config.timeoutMs / 1000)));
        } else {
          setProvider('openai-compatible');
          setBaseUrl('');
          setModel('');
          setTimeoutMs('60');
        }
        setApiKey('');
      } catch (caught) {
        if (!stopped) setError(caught instanceof Error ? caught.message : '读取图片模型配置失败');
      } finally {
        if (!stopped) setLoading(false);
      }
    })();
    return () => { stopped = true; };
  }, [api, accountId]);

  async function handleSave() {
    if (!baseUrl.trim() || !model.trim()) { setError('请填写 Base URL 与模型。'); return; }
    if (!config && apiKey.trim().length < 8) { setError('新建配置需要填写 API Key（至少 8 位）。'); return; }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await api.save({
        accountId,
        ...(config?.id ? { configId: config.id, expectedVersion: config.version } : {}),
        provider: provider.trim(),
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        timeoutMs: Math.min(Math.max(Number(timeoutMs) || 60, 10), 120) * 1000,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setConfig(saved);
      setApiKey('');
      setNotice('图片模型配置已保存。');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '保存失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  async function handleTest() {
    if (!baseUrl.trim() || !model.trim()) { setError('请先填写 Base URL 与模型再测试。'); return; }
    if (!config && apiKey.trim().length < 8) { setError('测试需要填写 API Key。'); return; }
    setTesting(true);
    setError(null);
    setTestResult(null);
    try {
      const result = await api.test({
        accountId,
        ...(config?.id ? { configId: config.id } : {}),
        provider: provider.trim(),
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        timeoutMs: Math.min(Math.max(Number(timeoutMs) || 60, 10), 120) * 1000,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setTestResult(`连接通过：${result.provider} / ${result.model}，${result.latencyMs}ms，模型列表 ${result.models.length} 个（测试不生成图片，不计费）。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '连接测试失败');
    } finally {
      setTesting(false);
    }
  }

  return <article className="card panel" data-testid="image-provider-panel">
    <div className="panel-head">
      <div>
        <p className="eyebrow">Image Model</p>
        <h2>图片模型（自动上架 AI 生图）</h2>
        <p>OpenAI 兼容的 images/generations 接口，与文案模型解耦：文案走 A 模型、生图走 B 模型也可以。密钥只存加密引用，不回显。</p>
      </div>
      <span className="settings-scope-chip">{props.accountName ?? '未选择账号'}</span>
    </div>
    {loading && <div className="settings-state loading"><span className="settings-spinner" />正在读取图片模型配置…</div>}
    {!loading && !config && <div className="settings-state empty"><strong>当前账号未配置图片模型</strong><span>未配置时自动上架照常生成文案，图片步骤会提示“未配置图片模型，请先配置或上传自己的图片”，不会静默失败。</span></div>}
    {!loading && config && <p className="ui-field-hint">已配置：{config.provider} / {config.model} · {config.baseUrl} · 密钥 {config.apiKeyHint ?? '已配置'} · 版本 {config.version}</p>}
    {!loading && <div className="settings-form-grid">
      <InputField label="Provider" value={provider} onChange={(event) => setProvider(event.target.value)} required />
      <InputField label="Base URL" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.example.com/v1" required />
      <InputField label="模型" value={model} onChange={(event) => setModel(event.target.value)} placeholder="例如 gpt-image-1.5" required />
      <InputField label="超时（秒，10–120）" type="number" min="10" max="120" step="1" inputMode="numeric" value={timeoutMs} onChange={(event) => setTimeoutMs(event.target.value)} />
      <InputField fieldClassName="full" label={config ? 'API Key（留空则保持不变）' : 'API Key'} type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} autoComplete="new-password" placeholder={config ? '留空保持原密钥' : '输入图片模型的 API Key'} required={!config} minLength={8} />
    </div>}
    {error && <div className="inline-error" role="alert">{error}</div>}
    {testResult && <p className="auto-listing-notice" role="status">{testResult}</p>}
    {notice && <p className="auto-listing-notice" role="status">{notice}</p>}
    <p className="ui-field-hint">AI 图仅适用于全新、标准化的商品；二手、带瑕疵的商品请用实拍图。单草稿生图上限 6 张（含重试），超预算停生成并提示。</p>
    <div className="modal-actions">
      <Button variant="ghost" type="button" onClick={() => void handleTest()} disabled={busy || testing || loading}>{testing ? '测试中…' : '测试连接'}</Button>
      <Button variant="primary" type="button" onClick={() => void handleSave()} disabled={busy || testing || loading}>{busy ? '保存中…' : config ? '保存修改' : '保存配置'}</Button>
    </div>
  </article>;
}
