export type LlmProvider = 'openai' | 'anthropic' | 'gemini' | 'custom';

export interface LlmConfig {
  provider: LlmProvider;
  modelName: string;
  apiKey: string;
  customEndpoint?: string | null;
}

export interface LlmToolCallResult {
  ok: boolean;
  toolCalled: boolean;
  message: string;
  tokensUsed: number;
  costUsd: number;
}

export interface TirionEditProposal {
  updatedContent: string;
  explanation: string;
  tokensUsed: number;
  costUsd: number;
}

function estimateCostUsd(modelName: string, tokens: number): number {
  const lower = modelName.toLowerCase();
  const ratePer1k = lower.includes('sonnet') || lower.includes('pro') || lower.includes('gpt-4o') && !lower.includes('mini')
    ? 0.006
    : 0.0005;
  return Number(((tokens / 1000) * ratePer1k).toFixed(6));
}

function normalizeOpenAiBaseUrl(customEndpoint?: string | null): string {
  if (!customEndpoint) return 'https://api.openai.com/v1';
  const trimmed = customEndpoint.replace(/\/$/, '');
  return trimmed.endsWith('/chat/completions')
    ? trimmed.replace(/\/chat\/completions$/, '')
    : trimmed;
}

export async function testToolCallingConnection(cfg: LlmConfig): Promise<LlmToolCallResult> {
  if (!cfg.apiKey) {
    return {
      ok: false,
      toolCalled: false,
      message: 'API key is missing.',
      tokensUsed: 0,
      costUsd: 0,
    };
  }

  try {
    if (cfg.provider === 'anthropic') {
      const endpoint = cfg.customEndpoint?.trim() || 'https://api.anthropic.com/v1/messages';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'x-api-key': cfg.apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: cfg.modelName,
          max_tokens: 128,
          tools: [
            {
              name: 'verify_connection',
              description: 'Confirm tool calling is operational for Vigilante.',
              input_schema: {
                type: 'object',
                properties: { status: { type: 'string' } },
                required: ['status'],
              },
            },
          ],
          tool_choice: { type: 'tool', name: 'verify_connection' },
          messages: [{ role: 'user', content: 'Call verify_connection with status "ready".' }],
        }),
      });
      if (!res.ok) {
        const err = await res.text();
        return {
          ok: false,
          toolCalled: false,
          message: `Anthropic error (${res.status}): ${err.slice(0, 200)}`,
          tokensUsed: 0,
          costUsd: 0,
        };
      }
      const data = (await res.json()) as {
        content?: Array<{ type: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const toolCalled = Boolean(data.content?.some((c) => c.type === 'tool_use'));
      const tokens = (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0);
      return {
        ok: toolCalled,
        toolCalled,
        message: toolCalled
          ? 'Tool-calling handshake succeeded.'
          : 'Model responded without calling the requested tool.',
        tokensUsed: tokens,
        costUsd: estimateCostUsd(cfg.modelName, tokens),
      };
    }

    if (cfg.provider === 'gemini') {
      const base =
        cfg.customEndpoint?.trim() || 'https://generativelanguage.googleapis.com/v1beta';
      const url = `${base.replace(/\/$/, '')}/models/${encodeURIComponent(cfg.modelName)}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': cfg.apiKey,
        },
        body: JSON.stringify({
          contents: [
            { role: 'user', parts: [{ text: 'Call verify_connection with status "ready".' }] },
          ],
          tools: [
            {
              functionDeclarations: [
                {
                  name: 'verify_connection',
                  description: 'Confirm tool calling is operational for Vigilante.',
                  parameters: {
                    type: 'OBJECT',
                    properties: { status: { type: 'STRING' } },
                    required: ['status'],
                  },
                },
              ],
            },
          ],
          toolConfig: {
            functionCallingConfig: {
              mode: 'ANY',
              allowedFunctionNames: ['verify_connection'],
            },
          },
        }),
      });
      if (!res.ok) {
        const err = await res.text();
        return {
          ok: false,
          toolCalled: false,
          message: `Gemini error (${res.status}): ${err.slice(0, 200)}`,
          tokensUsed: 0,
          costUsd: 0,
        };
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ functionCall?: unknown }> } }>;
        usageMetadata?: { totalTokenCount?: number };
      };
      const toolCalled = Boolean(
        data.candidates?.[0]?.content?.parts?.some((p) => Boolean(p.functionCall)),
      );
      const tokens = data.usageMetadata?.totalTokenCount ?? 0;
      return {
        ok: toolCalled,
        toolCalled,
        message: toolCalled
          ? 'Tool-calling handshake succeeded.'
          : 'Gemini responded without invoking the verification tool.',
        tokensUsed: tokens,
        costUsd: estimateCostUsd(cfg.modelName, tokens),
      };
    }

    // OpenAI or OpenAI-compatible custom endpoint
    const base = normalizeOpenAiBaseUrl(cfg.customEndpoint);
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: cfg.modelName,
        max_tokens: 120,
        messages: [{ role: 'user', content: 'Call verify_connection with status "ready".' }],
        tools: [
          {
            type: 'function',
            function: {
              name: 'verify_connection',
              description: 'Confirm tool calling is operational for Vigilante.',
              parameters: {
                type: 'object',
                properties: { status: { type: 'string' } },
                required: ['status'],
              },
            },
          },
        ],
        tool_choice: { type: 'function', function: { name: 'verify_connection' } },
      }),
    });

    if (!res.ok) {
      const err = await res.text();
      return {
        ok: false,
        toolCalled: false,
        message: `Provider error (${res.status}): ${err.slice(0, 200)}`,
        tokensUsed: 0,
        costUsd: 0,
      };
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { tool_calls?: Array<{ function?: { name?: string } }> } }>;
      usage?: { total_tokens?: number };
    };
    const toolCalled = Boolean(data.choices?.[0]?.message?.tool_calls?.length);
    const tokens = data.usage?.total_tokens ?? 0;
    return {
      ok: toolCalled,
      toolCalled,
      message: toolCalled
        ? 'Tool-calling handshake succeeded.'
        : 'Model did not emit a tool call.',
      tokensUsed: tokens,
      costUsd: estimateCostUsd(cfg.modelName, tokens),
    };
  } catch (err) {
    return {
      ok: false,
      toolCalled: false,
      message: err instanceof Error ? err.message : 'Connection failed.',
      tokensUsed: 0,
      costUsd: 0,
    };
  }
}

export async function requestSingleFileFix(params: {
  cfg: LlmConfig;
  filePath: string;
  fileContent: string;
  sonarRule: string;
  sonarMessage: string;
  lineNumber: number;
  runtimeConstraints: string;
  previousFailure?: string;
}): Promise<TirionEditProposal> {
  const prompt = [
    `Fix the SonarQube issue in "${params.filePath}" at line ${params.lineNumber}.`,
    `Rule: ${params.sonarRule}`,
    `Message: ${params.sonarMessage}`,
    `Supported runtime/browser constraints: ${params.runtimeConstraints || 'Preserve existing compatibility.'}`,
    params.previousFailure
      ? `Previous attempt failed verification with: ${params.previousFailure}. Fix carefully without changing unrelated code.`
      : 'Make the minimal, safest surgical change to this single file only.',
    '',
    'Current file content:',
    '```',
    params.fileContent,
    '```',
  ].join('\n');

  if (params.cfg.provider === 'anthropic') {
    const endpoint = params.cfg.customEndpoint?.trim() || 'https://api.anthropic.com/v1/messages';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'x-api-key': params.cfg.apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: params.cfg.modelName,
        max_tokens: 4096,
        tools: [
          {
            name: 'apply_single_file_fix',
            description: 'Return the complete updated content for the single target file.',
            input_schema: {
              type: 'object',
              properties: {
                updatedContent: { type: 'string' },
                explanation: { type: 'string' },
              },
              required: ['updatedContent', 'explanation'],
            },
          },
        ],
        tool_choice: { type: 'tool', name: 'apply_single_file_fix' },
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(`Anthropic fix request failed (${res.status}).`);
    const data = (await res.json()) as {
      content?: Array<{ type: string; input?: { updatedContent?: string; explanation?: string } }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const call = data.content?.find((c) => c.type === 'tool_use');
    if (!call?.input?.updatedContent) {
      throw new Error('Model did not return updated file content.');
    }
    const tokens = (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0);
    return {
      updatedContent: call.input.updatedContent,
      explanation: call.input.explanation || 'Applied surgical fix.',
      tokensUsed: tokens,
      costUsd: estimateCostUsd(params.cfg.modelName, tokens),
    };
  }

  if (params.cfg.provider === 'gemini') {
    const base = params.cfg.customEndpoint?.trim() || 'https://generativelanguage.googleapis.com/v1beta';
    const url = `${base.replace(/\/$/, '')}/models/${encodeURIComponent(params.cfg.modelName)}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': params.cfg.apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        tools: [
          {
            functionDeclarations: [
              {
                name: 'apply_single_file_fix',
                description: 'Return the complete updated content for the single target file.',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    updatedContent: { type: 'STRING' },
                    explanation: { type: 'STRING' },
                  },
                  required: ['updatedContent', 'explanation'],
                },
              },
            ],
          },
        ],
        toolConfig: {
          functionCallingConfig: {
            mode: 'ANY',
            allowedFunctionNames: ['apply_single_file_fix'],
          },
        },
      }),
    });
    if (!res.ok) throw new Error(`Gemini fix request failed (${res.status}).`);
    const data = (await res.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            functionCall?: { args?: { updatedContent?: string; explanation?: string } };
          }>;
        };
      }>;
      usageMetadata?: { totalTokenCount?: number };
    };
    const fnArgs = data.candidates?.[0]?.content?.parts?.find((p) => p.functionCall)?.functionCall?.args;
    if (!fnArgs?.updatedContent) throw new Error('Gemini did not return updated file content.');
    const tokens = data.usageMetadata?.totalTokenCount ?? 0;
    return {
      updatedContent: fnArgs.updatedContent,
      explanation: fnArgs.explanation || 'Applied surgical fix.',
      tokensUsed: tokens,
      costUsd: estimateCostUsd(params.cfg.modelName, tokens),
    };
  }

  const base = normalizeOpenAiBaseUrl(params.cfg.customEndpoint);
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: params.cfg.modelName,
      messages: [{ role: 'user', content: prompt }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'apply_single_file_fix',
            description: 'Return the complete updated content for the single target file.',
            parameters: {
              type: 'object',
              properties: {
                updatedContent: { type: 'string' },
                explanation: { type: 'string' },
              },
              required: ['updatedContent', 'explanation'],
            },
          },
        },
      ],
      tool_choice: { type: 'function', function: { name: 'apply_single_file_fix' } },
    }),
  });
  if (!res.ok) throw new Error(`Model fix request failed (${res.status}).`);
  const data = (await res.json()) as {
    choices?: Array<{
      message?: {
        tool_calls?: Array<{ function?: { arguments?: string } }>;
      };
    }>;
    usage?: { total_tokens?: number };
  };
  const rawArgs = data.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments;
  if (!rawArgs) throw new Error('Model did not return a tool-call fix payload.');
  const parsed = JSON.parse(rawArgs) as { updatedContent?: string; explanation?: string };
  if (!parsed.updatedContent) throw new Error('Model returned empty updatedContent.');
  const tokens = data.usage?.total_tokens ?? 0;
  return {
    updatedContent: parsed.updatedContent,
    explanation: parsed.explanation || 'Applied surgical fix.',
    tokensUsed: tokens,
    costUsd: estimateCostUsd(params.cfg.modelName, tokens),
  };
}
