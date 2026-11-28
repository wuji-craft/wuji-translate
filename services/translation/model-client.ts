/*
 * 大模型请求相关业务
 */
import { browser } from 'wxt/browser';
import providersRegistry from '@/data/providers.json';
import { getCustomModelConfig, getModelApiKey, getSelectedModelProvider } from '@/services/settings';

export type ModelRequestErrorCode =
  | 'config'
  | 'https-required'
  | 'auth'
  | 'permission'
  | 'balance'
  | 'rate-limit'
  | 'model'
  | 'network'
  | 'timeout'
  | 'invalid-response'
  | 'unknown';
export interface ModelRequestConfig {
  custom?: boolean;
  endpoint: string;
  model: string;
  requestDefaults: Record<string, unknown>;
}

export class ModelRequestError extends Error {
  constructor(public readonly code: ModelRequestErrorCode) {
    super(code);
    this.name = 'ModelRequestError';
  }
}

const allowedEndpoints = new Set([
  'https://api.deepseek.com/chat/completions',
  'https://api.openai.com/v1/chat/completions',
  'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
  'https://api.moonshot.cn/v1/chat/completions',
]);

// 自定义接口地址
export function buildChatUrl(input: string): string {
  try {
    const url = new URL(input.trim());
    const host = url.hostname.toLowerCase();
    const ipv4 = host.split('.').map(Number);
    const privateIpv4 = ipv4.length === 4 && ipv4.every(part => Number.isInteger(part) && part >= 0 && part <= 255)
      && (ipv4[0] === 127 || ipv4[0] === 10 || (ipv4[0] === 192 && ipv4[1] === 168)
        || (ipv4[0] === 172 && ipv4[1]! >= 16 && ipv4[1]! <= 31) || (ipv4[0] === 169 && ipv4[1] === 254));
    const localHost = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
      || host === '[::1]' || /^\[f[cd][0-9a-f]{2}:/.test(host) || /^\[fe[89ab][0-9a-f]:/.test(host);
    if (url.protocol === 'http:' && !(localHost || privateIpv4)) {
      throw new ModelRequestError('https-required');
    }
    if (!['http:', 'https:'].includes(url.protocol)
      || url.username || url.password || url.search || url.hash) throw new Error();
    const path = url.pathname.replace(/\/+$/, '');
    url.pathname = path.endsWith('/chat/completions') ? path : `${path}/chat/completions`;
    return url.href;
  } catch (error) {
    if (error instanceof ModelRequestError) throw error;
    throw new ModelRequestError('config');
  }
}

export function customModelPermissionPattern(endpoint: string): string {
  const url = new URL(buildChatUrl(endpoint));
  // 站点权限不含端口
  return `${url.protocol}//${url.hostname}/*`;
}

export function isCustomModelConfigured(config: { baseUrl: string; model: string }): boolean {
  if (!config.model.trim()) return false;
  try {
    buildChatUrl(config.baseUrl);
    return true;
  } catch {
    return false;
  }
}

export async function resolveModel(): Promise<{
  apiKey: string;
  config: ModelRequestConfig;
  jsonOutput: boolean;
}> {
  const providerId = await getSelectedModelProvider();
  const apiKey = await getModelApiKey(providerId);
  if (providerId === 'custom') {
    const custom = await getCustomModelConfig();
    if (!isCustomModelConfigured(custom)) throw new ModelRequestError('config');
    return {
      apiKey,
      jsonOutput: false,
      config: {
        custom: true,
        endpoint: buildChatUrl(custom.baseUrl),
        model: custom.model.trim(),
        requestDefaults: {},
      },
    };
  }

  if (!apiKey.trim()) throw new ModelRequestError('auth');
  const provider = providersRegistry.providers[providerId];
  return {
    apiKey,
    jsonOutput: true,
    config: {
      endpoint: provider.endpoint,
      model: provider.defaultModel,
      requestDefaults: provider.requestDefaults,
    },
  };
}

function errorCodeFromStatus(status: number, message: string): ModelRequestErrorCode {
  const normalized = message.toLowerCase();
  if (status === 401) return 'auth';
  if (status === 403) return 'permission';
  if (status === 402 || /balance|billing|quota|credit|余额|欠费/.test(normalized)) return 'balance';
  if (status === 429) return 'rate-limit';
  if (status === 404 || /model.*(not found|unavailable)|模型.*(不存在|不可用)/.test(normalized)) return 'model';
  return 'unknown';
}

function readErrorMessage(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const error = 'error' in value ? value.error : undefined;
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  return '';
}

function readReply(value: unknown): string {
  if (!value || typeof value !== 'object' || !('choices' in value) || !Array.isArray(value.choices)) return '';
  const first = value.choices[0];
  if (!first || typeof first !== 'object' || !('message' in first)) return '';
  const message = first.message;
  if (!message || typeof message !== 'object' || !('content' in message) || typeof message.content !== 'string') return '';
  return message.content;
}

async function assertModelAccess(config: ModelRequestConfig): Promise<void> {
  if (config.custom) {
    const saved = await getCustomModelConfig();
    if (!isCustomModelConfigured(saved) || config.endpoint !== buildChatUrl(saved.baseUrl)
      || config.model !== saved.model.trim()) throw new ModelRequestError('config');
    if (!(await browser.permissions.contains({ origins: [customModelPermissionPattern(config.endpoint)] }))) {
      throw new ModelRequestError('permission');
    }
  } else if (!allowedEndpoints.has(config.endpoint)) {
    throw new ModelRequestError('permission');
  }
}

function createRequestHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;
  return headers;
}

async function readFailedResponse(response: Response): Promise<never> {
  let message = '';
  try {
    message = readErrorMessage(await response.json());
  } catch {
    // 非 JSON 错误仍按状态码处理
  }
  throw new ModelRequestError(errorCodeFromStatus(response.status, message));
}

async function fetchModel(
  config: ModelRequestConfig,
  apiKey: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
  beforeSend?: () => Promise<void>,
): Promise<Response> {
  await assertModelAccess(config);
  if (beforeSend) await beforeSend();
  if (signal.aborted) throw new ModelRequestError('timeout');
  try {
    return await fetch(config.endpoint, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      signal,
      headers: createRequestHeaders(apiKey),
      body: JSON.stringify(body),
    });
  } catch {
    if (signal.aborted) throw new ModelRequestError('timeout');
    throw new ModelRequestError('network');
  }
}

async function* readServerSentEvents(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines: string[] = [];

  function flushEvent(): string | undefined {
    if (!dataLines.length) return undefined;
    const data = dataLines.join('\n');
    dataLines = [];
    return data;
  }

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/u);
      buffer = done ? '' : (lines.pop() ?? '');

      for (const line of lines) {
        if (!line) {
          const event = flushEvent();
          if (event !== undefined) yield event;
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }

      if (done) {
        if (buffer.startsWith('data:')) dataLines.push(buffer.slice(5).trimStart());
        const event = flushEvent();
        if (event !== undefined) yield event;
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function readStreamFrame(value: unknown): { text: string; finishReason?: string } {
  if (!value || typeof value !== 'object' || !('choices' in value) || !Array.isArray(value.choices)) {
    return { text: '' };
  }
  const choice = value.choices[0];
  if (!choice || typeof choice !== 'object') return { text: '' };
  const delta = 'delta' in choice && choice.delta && typeof choice.delta === 'object'
    ? choice.delta : undefined;
  const text = delta && 'content' in delta && typeof delta.content === 'string'
    ? delta.content : '';
  const finishReason = 'finish_reason' in choice && typeof choice.finish_reason === 'string'
    ? choice.finish_reason : undefined;
  return { text, finishReason };
}

export interface ModelStreamOptions {
  jsonOutput?: boolean;
  onDelta: (text: string) => void;
}

export async function requestModelStream(
  config: ModelRequestConfig,
  apiKey: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  signal: AbortSignal,
  options: ModelStreamOptions,
): Promise<string> {
  const response = await fetchModel(config, apiKey, {
    ...config.requestDefaults,
    model: config.model,
    messages,
    stream: true,
    ...(options.jsonOutput ? { response_format: { type: 'json_object' } } : {}),
  }, signal);
  if (!response.ok) return readFailedResponse(response);
  if (!response.body) throw new ModelRequestError('invalid-response');

  let reply = '';
  let finishReason: string | undefined;
  try {
    for await (const data of readServerSentEvents(response.body)) {
      if (data === '[DONE]') break;
      const frame = readStreamFrame(JSON.parse(data));
      if (frame.finishReason) finishReason = frame.finishReason;
      if (!frame.text) continue;
      reply += frame.text;
      options.onDelta(frame.text);
    }
  } catch (error) {
    if (error instanceof ModelRequestError) throw error;
    if (signal.aborted) throw new ModelRequestError('timeout');
    throw new ModelRequestError('invalid-response');
  }

  if (!reply.trim() || finishReason === 'length' || finishReason === 'content_filter') {
    throw new ModelRequestError('invalid-response');
  }
  return reply;
}

async function requestModelBody(
  config: ModelRequestConfig,
  apiKey: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  signal: AbortSignal,
  jsonOutput = false,
  beforeSend?: () => Promise<void>,
): Promise<unknown> {
  const response = await fetchModel(config, apiKey, {
    ...config.requestDefaults,
    model: config.model,
    messages,
    stream: false,
    ...(jsonOutput ? { response_format: { type: 'json_object' } } : {}),
  }, signal, beforeSend);

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    if (signal.aborted) throw new ModelRequestError('timeout');
    throw new ModelRequestError(response.ok ? 'invalid-response' : errorCodeFromStatus(response.status, ''));
  }

  if (!response.ok) throw new ModelRequestError(errorCodeFromStatus(response.status, readErrorMessage(body)));
  return body;
}

export interface ModelTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

// token 消耗
function readTokenUsage(body: unknown): ModelTokenUsage | undefined {
  if (!body || typeof body !== 'object' || !('usage' in body)
    || !body.usage || typeof body.usage !== 'object') return;
  const usage = body.usage as Record<string, unknown>;
  const input = usage.prompt_tokens;
  const output = usage.completion_tokens;
  const total = usage.total_tokens;
  const isCount = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  if (!isCount(input) || !isCount(output)) return;
  const totalTokens = isCount(total) ? total : input + output;
  if (!Number.isSafeInteger(totalTokens)) return;
  return { inputTokens: input, outputTokens: output, totalTokens };
}

export async function requestPageBatchModel(
  config: ModelRequestConfig,
  apiKey: string,
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  signal: AbortSignal,
  jsonOutput: boolean,
  beforeSend?: () => Promise<void>,
) {
  const body = await requestModelBody(config, apiKey, messages, signal, jsonOutput, beforeSend);
  if (!body || typeof body !== 'object' || !('choices' in body) || !Array.isArray(body.choices)) {
    throw new ModelRequestError('invalid-response');
  }
  const choice = body.choices[0];
  if (!choice || typeof choice !== 'object') throw new ModelRequestError('invalid-response');
  const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : undefined;
  const refused = finishReason === 'content_filter' || !!choice.message?.refusal;
  return { text: readReply(body).trim(), refused, finishReason, usage: readTokenUsage(body) };
}

export async function requestModel(
  config: ModelRequestConfig,
  apiKey: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  signal: AbortSignal,
  connectionTest = false,
): Promise<string> {
  const body = await requestModelBody(config, apiKey, messages, signal);
  // 单令牌测试可能没有正文
  if (connectionTest) {
    if (!body || typeof body !== 'object' || ('error' in body && body.error)
      || !('choices' in body) || !Array.isArray(body.choices) || !body.choices.length) {
      throw new ModelRequestError('invalid-response');
    }
    const choice = body.choices[0];
    if (!choice || typeof choice !== 'object' || !('message' in choice)
      || !choice.message || typeof choice.message !== 'object'
      || !('role' in choice.message) || choice.message.role !== 'assistant'
      || !('content' in choice.message)
      || (typeof choice.message.content !== 'string' && choice.message.content !== null)
      || (!readReply(body).trim() && (!('finish_reason' in choice) || choice.finish_reason !== 'length'))) {
      throw new ModelRequestError('invalid-response');
    }
    return readReply(body).trim();
  }
  const reply = readReply(body).trim();
  if (!reply) throw new ModelRequestError('invalid-response');
  return reply;
}
