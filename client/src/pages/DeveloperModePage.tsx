import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, KeyRound, Lock, RotateCcw, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api';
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
    title: 'Tirion · Attempt 1',
    subtitle: 'Primary code-editing model on the initial fix attempt.',
  },
  llm_tirion_2: {
    title: 'Tirion · Repair Attempt 2',
    subtitle: 'Escalated repair model used only if Attempt 1 fails tests or quality gate.',
  },
  llm_omega_1: {
    title: 'Omega · Attempt 1',
    subtitle: 'Primary planning and verification orchestrator model.',
  },
  llm_omega_2: {
    title: 'Omega · Repair Attempt 2',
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
        <div className="hud-panel chamfer-box p-8 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center border border-[#3F3421] bg-[#09090B]">
            <Lock className="h-5 w-5 text-[#D4A24C]" />
          </div>
          <h1 className="font-display mt-4 text-xl tracking-[0.14em] text-[#F5F2EB]">
            Developer Mode is Off
          </h1>
          <p className="mt-2 text-sm text-[#9A968E]">
            Developer Mode lets you customize separate Attempt 1 and Repair Attempt 2 models for
            Tirion and Omega. Enable it in Settings after re-verifying your password.
          </p>
          <Link
            to="/settings"
            className="chamfer-sm gold-btn mt-6 inline-block px-5 py-2.5 text-xs uppercase tracking-[0.14em]"
          >
            Go to Settings to Unlock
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
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#8F703B]">
            Advanced Agent Routing
          </span>
          <h1 className="font-display mt-1 text-2xl tracking-[0.14em] text-[#F5F2EB]">
            Developer Mode
          </h1>
          <p className="mt-1 text-xs text-[#9A968E]">
            Changes take effect from the next night shift. Keys are encrypted at rest and never shown again.
          </p>
        </div>
        <button
          type="button"
          onClick={handleResetDefaults}
          className="obsidian-btn flex items-center gap-2 px-4 py-2 text-xs uppercase tracking-[0.14em]"
        >
          <RotateCcw className="h-3.5 w-3.5 text-[#D4A24C]" /> Reset to default
        </button>
      </div>

      {banner && (
        <div role="status" className="mb-5 border border-[#34D399]/40 bg-[#34D399]/10 px-4 py-3 text-xs text-[#34D399]">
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
                  <section key={slotKey} className="hud-panel chamfer-box space-y-4 p-6">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h2 className="font-heading text-base font-semibold text-[#F5F2EB]">
                          {SLOT_LABELS[slotKey].title}
                        </h2>
                        <p className="mt-0.5 text-xs text-[#9A968E]">
                          {SLOT_LABELS[slotKey].subtitle}
                        </p>
                      </div>
                      {cfg.hasKey && (
                        <span className="flex items-center gap-1 border border-[#34D399]/40 bg-[#34D399]/10 px-2 py-0.5 font-mono-tabular text-[10px] text-[#34D399]">
                          <KeyRound className="h-3 w-3" /> ••••{cfg.last4}
                        </span>
                      )}
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block font-mono-tabular text-[10px] uppercase tracking-wider text-[#8F703B]">
                          Provider
                        </label>
                        <select
                          value={cfg.provider}
                          onChange={(e) => updateSlotField(slotKey, 'provider', e.target.value)}
                          className="mt-1 w-full border border-[#22201C] bg-[#09090B] px-3 py-2 text-xs text-[#F5F2EB]"
                        >
                          <option value="openai">OpenAI</option>
                          <option value="anthropic">Anthropic</option>
                          <option value="gemini">Google Gemini</option>
                          <option value="custom">Custom OpenAI-Compatible</option>
                        </select>
                      </div>
                      <div>
                        <label className="block font-mono-tabular text-[10px] uppercase tracking-wider text-[#8F703B]">
                          Model Name
                        </label>
                        <input
                          type="text"
                          value={cfg.modelName}
                          onChange={(e) => updateSlotField(slotKey, 'modelName', e.target.value)}
                          placeholder="gpt-4o-mini"
                          className="font-mono-tabular mt-1 w-full border border-[#22201C] bg-[#09090B] px-3 py-2 text-xs text-[#F5F2EB]"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-mono-tabular text-[10px] uppercase tracking-wider text-[#8F703B]">
                        API Key {cfg.hasKey ? '(leave blank to keep stored key)' : ''}
                      </label>
                      <input
                        type="password"
                        value={draftKeys[slotKey] || ''}
                        onChange={(e) =>
                          setDraftKeys((prev) => ({ ...prev, [slotKey]: e.target.value }))
                        }
                        placeholder={cfg.hasKey ? `Stored (••••${cfg.last4})` : 'Enter API key'}
                        className="font-mono-tabular mt-1 w-full border border-[#22201C] bg-[#09090B] px-3 py-2 text-xs text-[#F5F2EB]"
                      />
                    </div>

                    <div>
                      <label className="block font-mono-tabular text-[10px] uppercase tracking-wider text-[#8F703B]">
                        Custom Endpoint (optional)
                      </label>
                      <input
                        type="url"
                        value={cfg.customEndpoint}
                        onChange={(e) => updateSlotField(slotKey, 'customEndpoint', e.target.value)}
                        placeholder="https://your-gateway.example.com/v1"
                        className="font-mono-tabular mt-1 w-full border border-[#22201C] bg-[#09090B] px-3 py-2 text-xs text-[#F5F2EB]"
                      />
                      {(hasCustomUrl || cfg.provider === 'custom') && (
                        <div className="mt-2 flex items-start gap-2 border border-[#F5A642]/40 bg-[#F5A642]/10 p-2.5 text-[11px] text-[#F5A642]">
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
                        className={`flex items-center gap-2 border px-3 py-2 text-xs ${
                          test.ok
                            ? 'border-[#34D399]/40 bg-[#34D399]/10 text-[#34D399]'
                            : 'border-[#E05A5A]/40 bg-[#E05A5A]/10 text-[#E05A5A]'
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
                          className="obsidian-btn px-3 py-1.5 font-mono-tabular text-[11px] uppercase"
                        >
                          Test connection
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveSlot(slotKey)}
                          className="chamfer-sm gold-btn px-4 py-1.5 font-mono-tabular text-[11px] uppercase"
                        >
                          Test &amp; Save
                        </button>
                      </div>
                      {cfg.hasKey && (
                        <button
                          type="button"
                          onClick={() => handleRemoveKey(slotKey)}
                          className="flex items-center gap-1 font-mono-tabular text-[11px] text-[#E05A5A] hover:underline"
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
                <section className="hud-panel p-6">
                  <h2 className="font-heading text-base font-semibold text-[#F5F2EB]">
                    Tokens &amp; Cost per Model
                  </h2>
                  {metrics.models.length === 0 ? (
                    <p className="mt-3 text-xs text-[#9A968E]">
                      No tasks executed yet — telemetry populates after your first shift.
                    </p>
                  ) : (
                    <div className="mt-4 space-y-2">
                      {metrics.models.map((m) => (
                        <div
                          key={m.model}
                          className="flex items-center justify-between border border-[#22201C] bg-[#09090B] px-3.5 py-2.5 font-mono-tabular text-xs"
                        >
                          <span className="text-[#F5F2EB]">{m.model}</span>
                          <span className="text-[#D4A24C]">
                            {m.tokens.toLocaleString()} tok · ${m.costUsd.toFixed(4)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="hud-panel p-6">
                  <h2 className="font-heading text-base font-semibold text-[#F5F2EB]">
                    Pass Rate per SonarQube Rule
                  </h2>
                  {metrics.rules.length === 0 ? (
                    <p className="mt-3 text-xs text-[#9A968E]">
                      No rule attempts recorded yet.
                    </p>
                  ) : (
                    <div className="mt-4 space-y-2">
                      {metrics.rules.map((r) => (
                        <div
                          key={r.rule}
                          className="flex items-center justify-between border border-[#22201C] bg-[#09090B] px-3.5 py-2.5 font-mono-tabular text-xs"
                        >
                          <span className="text-[#F5F2EB]">{r.rule}</span>
                          <span className="text-[#34D399]">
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
