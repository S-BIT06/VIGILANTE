import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, KeyRound, Lock, RotateCcw, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { Wave } from '../components/ui/Motion';
import { PageHead } from '../components/layout/PageHead';
import { useAuth } from '../context/AuthContext';
import { StatePanel } from '../components/ui/StatePanel';

type SlotKey = 'llm_tirion_1' | 'llm_tirion_2' | 'llm_omega_1' | 'llm_omega_2';

interface SlotData {
  provider: string;
  modelName: string;
  customEndpoint: string;
  hasKey: boolean;
  last4: string | null;
  updatedAt: string | null;
}

interface MetricsData {
  models: Array<{ model: string; tokens: number; costUsd: number; tasks: number }>;
  rules: Array<{ rule: string; total: number; passed: number; passRate: number }>;
}

const SLOT_LABELS: Record<SlotKey, { title: string; subtitle: string }> = {
  llm_tirion_1: {
    title: 'Tirion, first try',
    subtitle: 'Primary code-editing model on the initial fix attempt.',
  },
  llm_tirion_2: {
    title: 'Tirion, second try',
    subtitle: 'Escalated repair model used only if Attempt 1 fails tests or quality gate.',
  },
  llm_omega_1: {
    title: 'Omega, first try',
    subtitle: 'Primary planning and verification orchestrator model.',
  },
  llm_omega_2: {
    title: 'Omega, second try',
    subtitle: 'Escalated planner model for retry diagnostics.',
  },
};

export const DeveloperModePage: React.FC = () => {
  const { user, refreshSession } = useAuth();
  const [slots, setSlots] = useState<Record<SlotKey, SlotData> | null>(null);
  const [metrics, setMetrics] = useState<MetricsData | null>(null);
  const [draftKeys, setDraftKeys] = useState<Record<string, string>>({});
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; message: string } | undefined>
  >({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    if (!user?.developerModeEnabled) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [cfgRes, metRes] = await Promise.all([
        apiRequest<{ slots: Record<SlotKey, SlotData> }>('/api/developer-mode/config'),
        apiRequest<MetricsData>('/api/developer-mode/metrics'),
      ]);
      setSlots(cfgRes.slots);
      setMetrics(metRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load developer mode config.');
    } finally {
      setLoading(false);
    }
  }, [user?.developerModeEnabled]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  if (!user?.developerModeEnabled) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
        <div className="card p-8 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center border border-line-hi bg-well rounded-xl">
            <Lock className="h-5 w-5 text-brand-hi" />
          </div>
          <h1 className="page-title"><Wave>Developer mode is off</Wave></h1>
          <p className="mt-2 text-sm text-mute">
            Developer Mode lets you customize separate Attempt 1 and Repair Attempt 2 models for
            Tirion and Omega. Enable it in Settings after re-verifying your password.
          </p>
          <Link
            to="/settings"
            className="btn btn-primary mt-6"
          >
            Open settings
          </Link>
        </div>
      </div>
    );
  }

  const updateSlotField = (slot: SlotKey, field: keyof SlotData, value: string) => {
    setSlots((prev) =>
      prev
        ? {
            ...prev,
            [slot]: {
              ...prev[slot],
              [field]: value,
            },
          }
        : prev,
    );
  };

  const handleTest = async (slot: SlotKey) => {
    if (!slots) return;
    const cfg = slots[slot];
    setTestResults((prev) => ({ ...prev, [slot]: undefined }));
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>(
        '/api/developer-mode/test-connection',
        {
          method: 'POST',
          body: JSON.stringify({
            slot,
            provider: cfg.provider,
            modelName: cfg.modelName,
            customEndpoint: cfg.customEndpoint,
            apiKey: draftKeys[slot] || undefined,
          }),
        },
      );
      setTestResults((prev) => ({ ...prev, [slot]: { ok: res.ok, message: res.message } }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [slot]: { ok: false, message: err instanceof Error ? err.message : 'Test failed.' },
      }));
    }
  };

  const handleSaveSlot = async (slot: SlotKey) => {
    if (!slots) return;
    const cfg = slots[slot];
    setBanner(null);
    setError(null);
    try {
      const res = await apiRequest<{ last4: string }>('/api/developer-mode/config', {
        method: 'PUT',
        body: JSON.stringify({
          slot,
          provider: cfg.provider,
          modelName: cfg.modelName,
          customEndpoint: cfg.customEndpoint,
          apiKey: draftKeys[slot] || undefined,
        }),
      });
      setDraftKeys((prev) => ({ ...prev, [slot]: '' }));
      setBanner(`${SLOT_LABELS[slot].title} saved (••••${res.last4}). Applies from the next night.`);
      await loadConfig();
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [slot]: { ok: false, message: err instanceof Error ? err.message : 'Save failed.' },
      }));
    }
  };

  const handleRemoveKey = async (slot: SlotKey) => {
    await apiRequest(`/api/developer-mode/keys/${slot}`, { method: 'DELETE' });
    setBanner(`Removed API key from ${SLOT_LABELS[slot].title}.`);
    await loadConfig();
  };

  const handleResetDefaults = async () => {
    await apiRequest('/api/developer-mode/reset', { method: 'POST', body: '{}' });
    await refreshSession();
    setBanner('All Tirion and Omega model overrides reset to default.');
    await loadConfig();
  };

  return (
    <div className="page">
      <PageHead>
        <div>
          <h1 className="page-title"><Wave>Developer Mode</Wave></h1>
          <p className="mt-1 text-xs text-mute">
            Changes take effect from the next night shift. Keys are encrypted at rest and never shown again.
          </p>
        </div>
        <button
          type="button"
          onClick={handleResetDefaults}
          className="btn btn-quiet"
        >
          <RotateCcw className="h-3.5 w-3.5 text-brand-hi" /> Reset to default
        </button>
      </PageHead>

      {banner && (
        <div role="status" className="mb-5 border border-good/40 bg-good/10 px-4 py-3 text-xs text-good rounded-xl">
          {banner}
        </div>
      )}

      <StatePanel loading={loading} error={error} onRetry={loadConfig}>
        {slots && (
          <div className="space-y-6">
            <div className="grid gap-6 lg:grid-cols-2">
              {(Object.keys(SLOT_LABELS) as SlotKey[]).map((slotKey) => {
                const cfg = slots[slotKey];
                const test = testResults[slotKey];
                const hasCustomUrl = Boolean(cfg.customEndpoint?.trim());
                return (
                  <section key={slotKey} className="card space-y-4 p-6">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h2 className="text-base font-semibold text-ink">
                          {SLOT_LABELS[slotKey].title}
                        </h2>
                        <p className="mt-0.5 text-xs text-mute">
                          {SLOT_LABELS[slotKey].subtitle}
                        </p>
                      </div>
                      {cfg.hasKey && (
                        <span className="flex items-center gap-1 border border-brand-hi/40 bg-brand-hi/10 px-2 py-0.5 text-xs text-brand-hi rounded-full">
                          <KeyRound className="h-3 w-3" /> ••••{cfg.last4}
                        </span>
                      )}
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs text-mute">
                          Provider
                        </label>
                        <select
                          value={cfg.provider}
                          onChange={(e) => updateSlotField(slotKey, 'provider', e.target.value)}
                          className="mt-1 w-full border border-line bg-well px-3 py-2 text-xs text-ink rounded-xl"
                        >
                          <option value="openai">OpenAI</option>
                          <option value="anthropic">Anthropic</option>
                          <option value="gemini">Google Gemini</option>
                          <option value="custom">Custom OpenAI-Compatible</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-mute">
                          Model Name
                        </label>
                        <input
                          type="text"
                          value={cfg.modelName}
                          onChange={(e) => updateSlotField(slotKey, 'modelName', e.target.value)}
                          placeholder="gpt-4o-mini"
                          className="mt-1 w-full border border-line bg-well px-3 py-2 text-xs text-ink rounded-xl"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs text-mute">
                        API Key {cfg.hasKey ? '(leave blank to keep stored key)' : ''}
                      </label>
                      <input
                        type="password"
                        value={draftKeys[slotKey] || ''}
                        onChange={(e) =>
                          setDraftKeys((prev) => ({ ...prev, [slotKey]: e.target.value }))
                        }
                        placeholder={cfg.hasKey ? `Stored (••••${cfg.last4})` : 'Enter API key'}
                        className="mt-1 w-full border border-line bg-well px-3 py-2 text-xs text-ink rounded-xl"
                      />
                    </div>

                    <div>
                      <label className="block text-xs text-mute">
                        Custom Endpoint (optional)
                      </label>
                      <input
                        type="url"
                        value={cfg.customEndpoint}
                        onChange={(e) => updateSlotField(slotKey, 'customEndpoint', e.target.value)}
                        placeholder="https://your-gateway.example.com/v1"
                        className="mt-1 w-full border border-line bg-well px-3 py-2 text-xs text-ink rounded-xl"
                      />
                      {(hasCustomUrl || cfg.provider === 'custom') && (
                        <div className="mt-2 flex items-start gap-2 border border-warn/40 bg-warn/10 p-2.5 text-xs text-warn rounded-xl">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            Warning: a custom endpoint receives your repository source code during
                            fixes.
                          </span>
                        </div>
                      )}
                    </div>

                    {test && (
                      <div
                        className={`flex items-center gap-2 border px-3 py-2 text-xs rounded-xl ${
                          test.ok
                            ? 'border-brand-hi/40 bg-brand-hi/10 text-brand-hi'
                            : 'border-bad/40 bg-bad/10 text-bad'
                        }`}
                      >
                        {test.ok && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
                        <span>{test.message}</span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => handleTest(slotKey)}
                          className="btn btn-quiet"
                        >
                          Test connection
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveSlot(slotKey)}
                          className="btn btn-primary"
                        >
                          Test &amp; Save
                        </button>
                      </div>
                      {cfg.hasKey && (
                        <button
                          type="button"
                          onClick={() => handleRemoveKey(slotKey)}
                          className="flex items-center gap-1 text-xs text-bad hover:underline"
                        >
                          <Trash2 className="h-3 w-3" /> Remove key
                        </button>
                      )}
                    </div>
                  </section>
                );
              })}
            </div>

            {/* Real Telemetry: Tokens & Cost per Model + Pass Rate per Rule */}
            {metrics && (
              <div className="grid gap-6 md:grid-cols-2">
                <section className="card p-6">
                  <h2 className="text-base font-semibold text-ink">
                    Tokens &amp; Cost per Model
                  </h2>
                  {metrics.models.length === 0 ? (
                    <p className="mt-3 text-xs text-mute">
                      No tasks executed yet — telemetry populates after your first shift.
                    </p>
                  ) : (
                    <div className="mt-4 space-y-2">
                      {metrics.models.map((m) => (
                        <div
                          key={m.model}
                          className="flex items-center justify-between border border-line bg-well px-3.5 py-2.5 text-xs rounded-xl"
                        >
                          <span className="text-ink">{m.model}</span>
                          <span className="text-brand-hi">
                            {m.tokens.toLocaleString()} tokens, ${m.costUsd.toFixed(4)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="card p-6">
                  <h2 className="text-base font-semibold text-ink">
                    Pass Rate per SonarQube Rule
                  </h2>
                  {metrics.rules.length === 0 ? (
                    <p className="mt-3 text-xs text-mute">
                      No rule attempts recorded yet.
                    </p>
                  ) : (
                    <div className="mt-4 space-y-2">
                      {metrics.rules.map((r) => (
                        <div
                          key={r.rule}
                          className="flex items-center justify-between border border-line bg-well px-3.5 py-2.5 text-xs rounded-xl"
                        >
                          <span className="text-ink">{r.rule}</span>
                          <span className="text-brand-hi">
                            {r.passRate}% ({r.passed}/{r.total})
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        )}
      </StatePanel>
    </div>
  );
};
