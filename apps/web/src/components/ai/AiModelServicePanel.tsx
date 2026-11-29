import { useState } from 'react';
import {
  CheckCircle2,
  FileText,
  KeyRound,
  PauseCircle,
  PlayCircle,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  aiApi,
  type AiCredentialStatusItem,
  type ReportLlmPreset,
  useAiAdminMutations,
  useAiCredentialsQuery,
} from '../../api/ai-client';
import { formatApiError, isMfaRequiredError } from '../../api/hooks';
import { useI18n } from '../../i18n/translations';
import { InlineMfaStepUp } from '../InlineMfaStepUp';

interface ProviderPresetDef {
  id: ReportLlmPreset;
  labelZh: string;
  labelEn: string;
  defaultUrl: string;
  defaultModel: string;
  modelPlaceholder: string;
}

const PROVIDER_PRESETS: readonly ProviderPresetDef[] = [
  {
    id: 'deepseek',
    labelZh: 'DeepSeek',
    labelEn: 'DeepSeek',
    defaultUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-flash',
    modelPlaceholder: 'deepseek-flash / deepseek-chat',
  },
  {
    id: 'openai',
    labelZh: 'OpenAI',
    labelEn: 'OpenAI',
    defaultUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    modelPlaceholder: 'gpt-4o-mini / gpt-4.1-mini',
  },
  {
    id: 'openrouter',
    labelZh: 'OpenRouter',
    labelEn: 'OpenRouter',
    defaultUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    modelPlaceholder: 'openai/gpt-4o-mini / anthropic/claude-3.5-sonnet',
  },
  {
    id: 'custom',
    labelZh: '自定义 OpenAI 兼容接口',
    labelEn: 'Custom OpenAI-Compatible Endpoint',
    defaultUrl: '',
    defaultModel: '',
    modelPlaceholder: 'your-model-id',
  },
];

function inferPresetFromUrl(url?: string): ReportLlmPreset {
  const lower = (url ?? '').toLowerCase();
  if (lower.includes('api.deepseek.com')) return 'deepseek';
  if (lower.includes('api.openai.com')) return 'openai';
  if (lower.includes('openrouter.ai')) return 'openrouter';
  return 'custom';
}

function formatMaskedKey(hint?: string): string {
  if (!hint) return '';
  const tail = hint.slice(-4);
  return `••••••••••••${tail}`;
}

export function AiModelServicePanel({ onNavigate }: { onNavigate?: (path: string) => void }) {
  const { t } = useI18n();
  const credsQ = useAiCredentialsQuery(true);
  const mutations = useAiAdminMutations();

  const item: AiCredentialStatusItem | undefined = credsQ.data?.items.find((x) => x.provider === 'report_llm');

  const serverUrl = item?.config.apiUrl ?? item?.envConfig?.apiUrl ?? '';
  const serverModel = item?.config.model ?? item?.envConfig?.model ?? '';
  const serverPreset: ReportLlmPreset = item?.config.preset ?? (serverUrl ? inferPresetFromUrl(serverUrl) : 'deepseek');
  const serverSig = item
    ? `${item.source}:${item.revision}:${item.config.apiUrl ?? ''}:${item.config.model ?? ''}:${item.keyHint}`
    : '';

  const [draft, setDraft] = useState<{
    sig: string;
    preset: ReportLlmPreset;
    apiUrl: string;
    model: string;
    editingKey: boolean;
  } | null>(null);
  const [apiKey, setApiKey] = useState('');

  const activeDraft = draft && draft.sig === serverSig ? draft : null;
  const preset: ReportLlmPreset = activeDraft?.preset ?? serverPreset;
  const apiUrl: string = activeDraft?.apiUrl ?? (serverUrl || (serverPreset === 'deepseek' ? 'https://api.deepseek.com/v1' : ''));
  const model: string = activeDraft?.model ?? (serverModel || (serverPreset === 'deepseek' ? 'deepseek-flash' : ''));
  const editingKey: boolean = activeDraft?.editingKey ?? !item?.keyHint;

  const patchDraft = (patch: Partial<{ preset: ReportLlmPreset; apiUrl: string; model: string; editingKey: boolean }>) => {
    setDraft({
      sig: serverSig,
      preset: patch.preset ?? preset,
      apiUrl: patch.apiUrl ?? apiUrl,
      model: patch.model ?? model,
      editingKey: patch.editingKey ?? editingKey,
    });
  };

  const [probePending, setProbePending] = useState(false);
  const [probeResult, setProbeResult] = useState<{
    ok: boolean;
    message: string;
    latencyMs?: number;
    model?: string;
    jsonVerified?: boolean;
  } | null>(null);
  const [msg, setMsg] = useState<{ text: string; err?: boolean } | null>(null);
  const [pendingMfaAction, setPendingMfaAction] = useState<(() => Promise<void>) | null>(null);

  const runWithMfa = async (fn: () => Promise<void>) => {
    setMsg(null);
    try {
      await fn();
      setPendingMfaAction(null);
    } catch (err) {
      if (isMfaRequiredError(err)) {
        setPendingMfaAction(() => fn);
      } else {
        setMsg({ text: formatApiError(err), err: true });
      }
    }
  };

  const handlePresetChange = (next: ReportLlmPreset) => {
    setProbeResult(null);
    const def = PROVIDER_PRESETS.find((p) => p.id === next);
    if (!def) {
      patchDraft({ preset: next });
      return;
    }
    if (next !== 'custom') {
      let requireKey = editingKey;
      if (item?.config.apiUrl) {
        try {
          if (new URL(item.config.apiUrl).origin !== new URL(def.defaultUrl).origin) {
            requireKey = true;
            setApiKey('');
          }
        } catch {
          // ignore
        }
      }
      patchDraft({ preset: next, apiUrl: def.defaultUrl, model: def.defaultModel, editingKey: requireKey });
    } else {
      patchDraft({ preset: next });
    }
  };

  const effectiveUrl = (item?.config.apiUrl ?? '').trim().replace(/\/+$/, '');
  const draftUrl = apiUrl.trim().replace(/\/+$/, '');
  const draftModel = model.trim();
  const isDirty =
    Boolean(apiKey.trim()) ||
    draftUrl !== effectiveUrl ||
    draftModel !== (item?.config.model ?? '').trim();

  const statusTone =
    item?.source === 'disabled'
      ? { bg: '#FEF3C7', color: '#92400E', border: '#FDE68A', text: t('Disabled', '已停用') }
      : item?.configured
        ? {
            bg: '#E8F5EC',
            color: '#1F6B45',
            border: '#C6E6D1',
            text: probeResult?.ok ? t('Connected', '已连接') : t('Configured', '已配置'),
          }
        : { bg: '#F3F4F6', color: '#4B5563', border: '#E5E7EB', text: t('Unconfigured', '未配置') };

  const sourceLabel =
    item?.source === 'database'
      ? t('Database encrypted credential', '数据库加密凭证')
      : item?.source === 'env'
        ? t('Deployment environment variable', '部署环境变量')
        : item?.source === 'disabled'
          ? t('Disabled by administrator (Pure-data mode)', '已停用（当前强制纯数据报告模式）')
          : t('Unconfigured (Pure-data mode)', '未配置（当前纯数据报告模式）');

  const handleTestConnection = async () => {
    setProbePending(true);
    setProbeResult(null);
    setMsg(null);
    try {
      if (!isDirty && item?.configured) {
        const res = await aiApi.probeReportLlm();
        setProbeResult({
          ok: res.reachable && Boolean(res.jsonVerified ?? true),
          message: res.reachable
            ? t(
                `Verified ${res.model} @ ${res.baseUrlHost} (${res.latencyMs} ms, JSON ready)`,
                `连接成功：${res.model} @ ${res.baseUrlHost}（${res.latencyMs} ms，JSON 输出已验证）`,
              )
            : res.error || t('Connection probe failed', '连接测试失败'),
          latencyMs: res.latencyMs,
          model: res.model,
          jsonVerified: res.jsonVerified,
        });
      } else {
        await runWithMfa(async () => {
          const res = await mutations.testCredential.mutateAsync({
            provider: 'report_llm',
            body: {
              ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
              apiUrl: draftUrl || undefined,
              model: draftModel || undefined,
            },
          });
          setProbeResult({
            ok: res.ok,
            message: res.ok
              ? t(
                  `Verified ${res.model || draftModel} (${res.latencyMs ?? 0} ms, JSON ready)`,
                  `连接成功：${res.model || draftModel}（${res.latencyMs ?? 0} ms，JSON 输出已验证）`,
                )
              : res.message,
            latencyMs: res.latencyMs,
            model: res.model,
            jsonVerified: res.jsonVerified,
          });
        });
      }
    } catch (err) {
      setProbeResult({ ok: false, message: formatApiError(err) });
    } finally {
      setProbePending(false);
    }
  };

  const handleSave = () => {
    if (!draftUrl) {
      setMsg({ text: t('Please enter a valid HTTPS API endpoint URL.', '请填写有效的 HTTPS API 接口地址。'), err: true });
      return;
    }
    if (!draftModel) {
      setMsg({ text: t('Please enter the model ID.', '请填写模型名称（Model ID）。'), err: true });
      return;
    }
    if (!item?.hasStoredKey && !apiKey.trim()) {
      setMsg({
        text: t(
          'Saving database configuration for the first time requires entering an API key.',
          '首次保存数据库加密配置时请填写完整 API 密钥（不混用环境变量密钥）。',
        ),
        err: true,
      });
      patchDraft({ editingKey: true });
      return;
    }
    void runWithMfa(async () => {
      await mutations.saveCredential.mutateAsync({
        provider: 'report_llm',
        body: {
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          config: {
            preset,
            apiUrl: draftUrl,
            model: draftModel,
            enabled: true,
          },
        },
      });
      setApiKey('');
      setDraft(null);
      setProbeResult(null);
      setMsg({
        text: t(
          'Report LLM configuration saved and activated immediately for new report runs.',
          '智能报告模型配置已加密保存并即时生效（新报告任务将直接使用新配置，无需重启容器）。',
        ),
      });
    });
  };

  const handleDisable = () => {
    void runWithMfa(async () => {
      await mutations.saveCredential.mutateAsync({
        provider: 'report_llm',
        body: { config: { enabled: false } },
      });
      setProbeResult(null);
      setMsg({
        text: t(
          'Report LLM service disabled. New reports will run in pure-data mode without falling back to environment variables.',
          '已停用智能报告模型服务，新报告将强制运行纯数据模式（不会回退到部署环境变量）。',
        ),
      });
    });
  };

  const handleReEnable = () => {
    void runWithMfa(async () => {
      await mutations.saveCredential.mutateAsync({
        provider: 'report_llm',
        body: {
          config: {
            preset,
            apiUrl: draftUrl || undefined,
            model: draftModel || undefined,
            enabled: true,
          },
        },
      });
      setProbeResult(null);
      setMsg({
        text: t('Report LLM service re-enabled.', '已重新启用数据库中的智能报告模型配置。'),
      });
    });
  };

  const handleRestoreEnv = () => {
    void runWithMfa(async () => {
      await mutations.deleteCredential.mutateAsync('report_llm');
      setApiKey('');
      setProbeResult(null);
      setDraft(null);
      setMsg({
        text: item?.envConfigured
          ? t(
              'Database override cleared. Reverted to deployment environment configuration.',
              '已清除数据库覆盖配置，恢复使用部署环境变量默认配置。',
            )
          : t(
              'Database override cleared. No deployment environment LLM is configured; running in pure-data mode.',
              '已清除数据库配置。当前未检测到部署环境变量模型，报告将使用纯数据模式。',
            ),
      });
    });
  };

  const activePresetDef = PROVIDER_PRESETS.find((p) => p.id === preset) ?? PROVIDER_PRESETS[3];
  const busy =
    probePending ||
    mutations.saveCredential.isPending ||
    mutations.deleteCredential.isPending ||
    mutations.testCredential.isPending;

  return (
    <div style={{ display: 'grid', gap: 18, maxWidth: 820 }}>
      {credsQ.isError && (
        <div role="alert" className="wb-alert wb-alert--error">
          {formatApiError(credsQ.error)}
        </div>
      )}

      {msg && (
        <div role={msg.err ? 'alert' : 'status'} className={'wb-alert ' + (msg.err ? 'wb-alert--error' : 'wb-alert--success')}>
          {msg.text}
        </div>
      )}

      {pendingMfaAction && (
        <InlineMfaStepUp
          onVerified={async () => {
            await pendingMfaAction();
            setPendingMfaAction(null);
          }}
          onCancel={() => setPendingMfaAction(null)}
        />
      )}

      <section
        className="ds-card"
        style={{
          borderRadius: 16,
          overflow: 'hidden',
          border: '1px solid var(--line)',
          background: 'var(--panel, #fff)',
        }}
      >
        <header
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 16,
            padding: '20px 24px 18px',
            borderBottom: '1px solid var(--line)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <div
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                background: 'var(--surface-2, #F3F6F4)',
                display: 'grid',
                placeItems: 'center',
                color: 'var(--ink-2, #374151)',
                flexShrink: 0,
              }}
            >
              <FileText size={18} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: 17, fontWeight: 650, color: 'var(--ink)' }}>
                {t('Intelligent Report Generation', '智能报告生成')}
              </h2>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--muted)' }}>
                {t(
                  'Analysis synthesis and narrative generation for manual and scheduled research reports',
                  '研究报告的分析归纳与文字生成（覆盖手动研究报告、持续监测及周期报告）',
                )}
              </p>
            </div>
          </div>

          <span
            data-testid="report-llm-status-badge"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 12px',
              borderRadius: 999,
              fontSize: 12.5,
              fontWeight: 600,
              background: statusTone.bg,
              color: statusTone.color,
              border: `1px solid ${statusTone.border}`,
              whiteSpace: 'nowrap',
            }}
          >
            {statusTone.text}
          </span>
        </header>

        <div style={{ padding: '22px 24px', display: 'grid', gap: 18 }}>
          <label className="wb-field" style={{ gap: 7 }}>
            <span style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--ink-2, #374151)' }}>
              {t('Provider', '服务商')}
            </span>
            <select
              className="wb-input"
              aria-label={t('Provider', '服务商')}
              value={preset}
              onChange={(e) => handlePresetChange(e.target.value as ReportLlmPreset)}
              style={{ borderRadius: 12, height: 44, fontSize: 14 }}
            >
              {PROVIDER_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {t(p.labelEn, p.labelZh)}
                </option>
              ))}
            </select>
          </label>

          <label className="wb-field" style={{ gap: 7 }}>
            <span style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--ink-2, #374151)' }}>
              {t('API Endpoint URL', 'API 接口地址')}
            </span>
            <input
              type="url"
              className="wb-input"
              aria-label={t('API Endpoint URL', 'API 接口地址')}
              value={apiUrl}
              onChange={(e) => {
                patchDraft({ apiUrl: e.target.value });
                setProbeResult(null);
              }}
              placeholder="https://api.deepseek.com/v1"
              style={{ borderRadius: 12, height: 44, fontSize: 14 }}
            />
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>
              {t(
                'Public HTTPS OpenAI-compatible base URL only (SSRF private/loopback IP protection enforced).',
                '支持标准 OpenAI-compatible 公网 HTTPS 接口地址（自动补全 /chat/completions 并执行 SSRF 防护）。',
              )}
            </span>
          </label>

          <div className="wb-field" style={{ gap: 7 }}>
            <span style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--ink-2, #374151)' }}>
              {t('API Key', 'API 密钥')}
            </span>
            {!editingKey && item?.keyHint ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  height: 44,
                  padding: '0 14px',
                  borderRadius: 12,
                  border: '1px solid var(--line)',
                  background: 'var(--surface-2, #F8FAF9)',
                }}
              >
                <code style={{ fontSize: 14, letterSpacing: '0.04em', color: 'var(--ink-2, #374151)' }}>
                  {formatMaskedKey(item.keyHint)}
                </code>
                <button
                  type="button"
                  className="ds-btn ds-btn--ghost"
                  style={{ padding: '4px 10px', fontSize: 13 }}
                  onClick={() => {
                    patchDraft({ editingKey: true });
                    setApiKey('');
                  }}
                >
                  {t('Replace Key', '更换密钥')}
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="password"
                  className="wb-input"
                  aria-label={t('API Key', 'API 密钥')}
                  autoComplete="new-password"
                  value={apiKey}
                  onChange={(e) => {
                    setApiKey(e.target.value);
                    setProbeResult(null);
                  }}
                  placeholder={
                    item?.hasStoredKey
                      ? t('Enter new API key (leave blank to keep stored DB key)', '输入新 API 密钥（不改接口主机时留空可沿用已存密钥）')
                      : 'sk-...'
                  }
                  style={{ borderRadius: 12, height: 44, fontSize: 14, flex: 1 }}
                />
                {item?.keyHint && (
                  <button
                    type="button"
                    className="ds-btn ds-btn--ghost"
                    style={{ height: 44, whiteSpace: 'nowrap' }}
                    onClick={() => {
                      patchDraft({ editingKey: false });
                      setApiKey('');
                    }}
                  >
                    {t('Cancel', '取消')}
                  </button>
                )}
              </div>
            )}
          </div>

          <label className="wb-field" style={{ gap: 7 }}>
            <span style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--ink-2, #374151)' }}>
              {t('Model Name (Model ID)', '模型名称')}
            </span>
            <input
              type="text"
              className="wb-input"
              aria-label={t('Model Name (Model ID)', '模型名称')}
              value={model}
              onChange={(e) => {
                patchDraft({ model: e.target.value });
                setProbeResult(null);
              }}
              placeholder={activePresetDef.modelPlaceholder}
              style={{ borderRadius: 12, height: 44, fontSize: 14 }}
            />
          </label>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              paddingTop: 4,
              fontSize: 13,
              color: 'var(--muted)',
            }}
          >
            <div>
              {t('Configuration source: ', '配置来源：')}
              <strong style={{ color: 'var(--ink-2, #374151)', fontWeight: 550 }}>{sourceLabel}</strong>
              {item?.updatedAt && (item.source === 'database' || item.source === 'disabled') && (
                <span style={{ marginLeft: 8, fontSize: 12 }}>
                  · {item.updatedByEmail ? `${item.updatedByEmail} ` : ''}
                  {new Date(item.updatedAt).toLocaleString()}
                </span>
              )}
            </div>
            {item?.envConfigured && (
              <span style={{ fontSize: 12 }}>
                {t('Deployment default:', '部署默认：')} {item.envConfig?.model || 'configured'}
              </span>
            )}
          </div>

          {probeResult && (
            <div
              role={probeResult.ok ? 'status' : 'alert'}
              data-testid="report-llm-probe-result"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '10px 14px',
                borderRadius: 10,
                fontSize: 13,
                background: probeResult.ok ? '#ECFDF5' : '#FEF2F2',
                color: probeResult.ok ? '#065F46' : '#991B1B',
                border: `1px solid ${probeResult.ok ? '#A7F3D0' : '#FECACA'}`,
              }}
            >
              {probeResult.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
              <span>{probeResult.message}</span>
            </div>
          )}

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
              paddingTop: 10,
              borderTop: '1px solid var(--line)',
            }}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="ds-btn ds-btn--ghost"
                disabled={busy}
                onClick={() => void handleTestConnection()}
                style={{ borderRadius: 10, height: 38, padding: '0 14px' }}
              >
                <ShieldCheck size={15} />
                {probePending ? t('Testing...', '测试中...') : t('Test Connection', '测试连接')}
              </button>

              {item?.source === 'disabled' ? (
                item.hasStoredKey && (
                  <button
                    type="button"
                    className="ds-btn ds-btn--ghost"
                    disabled={busy}
                    onClick={handleReEnable}
                    style={{ borderRadius: 10, height: 38, padding: '0 14px' }}
                  >
                    <PlayCircle size={15} />
                    {t('Re-enable Service', '重新启用')}
                  </button>
                )
              ) : (
                <button
                  type="button"
                  className="ds-btn ds-btn--ghost"
                  disabled={busy}
                  onClick={handleDisable}
                  style={{ borderRadius: 10, height: 38, padding: '0 14px', color: '#92400E' }}
                >
                  <PauseCircle size={15} />
                  {t('Disable LLM Service', '停用模型服务')}
                </button>
              )}

              {(item?.source === 'database' || item?.source === 'disabled') && (
                <button
                  type="button"
                  className="ds-btn ds-btn--ghost"
                  disabled={busy}
                  onClick={handleRestoreEnv}
                  style={{ borderRadius: 10, height: 38, padding: '0 14px' }}
                >
                  <RotateCcw size={14} />
                  {t('Restore Deployment Default', '恢复部署默认配置')}
                </button>
              )}
            </div>

            <button
              type="button"
              className="ds-btn"
              disabled={busy}
              onClick={handleSave}
              style={{
                borderRadius: 10,
                height: 40,
                padding: '0 22px',
                fontWeight: 600,
                background: '#3F6A58',
                borderColor: '#3F6A58',
                color: '#fff',
              }}
            >
              {mutations.saveCredential.isPending ? t('Saving...', '保存中...') : t('Save Configuration', '保存配置')}
            </button>
          </div>
        </div>
      </section>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
          padding: '12px 16px',
          borderRadius: 12,
          border: '1px solid var(--line)',
          background: 'var(--surface-2, #F8FAF9)',
          fontSize: 12.5,
          color: 'var(--muted)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <KeyRound size={14} />
          <span>
            {t(
              'Priority: 1) Enabled database credential -> 2) Deployment env variables -> 3) Pure-data report mode. Keys are AES-256-GCM encrypted at rest.',
              '生效优先级：1）已启用的数据库加密凭证 → 2）完整部署环境变量 → 3）纯数据报告模式；密钥采用 AES-256-GCM 加密存储，前端仅显示脱敏尾号。',
            )}
          </span>
        </div>
        {onNavigate && (
          <button
            type="button"
            className="ds-btn ds-btn--ghost"
            style={{ fontSize: 12, padding: '4px 10px' }}
            onClick={() => onNavigate('/admin/queue')}
          >
            {t('AI News Extraction & Rankings Keys', '管理 AI 资讯提取与榜单密钥')}
          </button>
        )}
      </div>
    </div>
  );
}
