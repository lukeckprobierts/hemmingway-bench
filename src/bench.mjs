import { performance } from 'node:perf_hooks';

export const DEFAULT_BASE_URL = 'https://cloud.hemmingway.io/v1';
export const DEFAULT_MODEL = 'qwen4-35b';
export const DEFAULT_PROMPT = 'Write a concise 120-word overview of event-driven architecture.';

/**
 * Return true if the hostname belongs to hemmingway.io or a subdomain thereof.
 */
export function isHemmingwayHost(hostname) {
  const normalized = String(hostname || '').toLowerCase();
  return normalized === 'hemmingway.io' || normalized.endsWith('.hemmingway.io');
}

/**
 * Resolve and validate the target API base URL and extract its lowercase hostname.
 */
export function resolveBaseUrl(baseUrl, env = process.env) {
  const candidate =
    baseUrl !== undefined && baseUrl !== null ? baseUrl : env?.HEMMINGWAY_BASE_URL || DEFAULT_BASE_URL;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid base URL: ${JSON.stringify(candidate)}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid base URL protocol "${parsed.protocol}" in ${candidate}; expected http: or https:`);
  }
  return {
    baseUrl: candidate,
    hostname: parsed.hostname.toLowerCase(),
  };
}

/**
 * Resolve the Bearer token with strict host-scoped environment variable isolation.
 * Explicit `apiKey` always takes precedence on any host.
 */
export function resolveApiKey({ baseUrl, apiKey, env = process.env } = {}) {
  const { baseUrl: resolvedBaseUrl, hostname } = resolveBaseUrl(baseUrl, env);

  if (apiKey !== undefined && apiKey !== null) {
    return {
      baseUrl: resolvedBaseUrl,
      hostname,
      apiKey: String(apiKey),
    };
  }

  if (isHemmingwayHost(hostname)) {
    const key = env?.HEMMINGWAY_API_KEY || '';
    if (!key && env?.OPENAI_API_KEY) {
      throw new Error(
        `Refusing to send OPENAI_API_KEY to ${hostname}. Set HEMMINGWAY_API_KEY, pass --api-key, or specify --base-url https://api.openai.com/v1.`,
      );
    }
    return { baseUrl: resolvedBaseUrl, hostname, apiKey: key };
  }

  const key = env?.OPENAI_API_KEY || '';
  if (!key && env?.HEMMINGWAY_API_KEY) {
    throw new Error(
      `Refusing to send HEMMINGWAY_API_KEY to ${hostname}. Set OPENAI_API_KEY or pass --api-key explicitly.`,
    );
  }
  return { baseUrl: resolvedBaseUrl, hostname, apiKey: key };
}

/**
 * Parse an SSE ReadableStream from an OpenAI-compatible chat completions endpoint.
 * Invokes `onEvent` with each parsed JSON payload until `[DONE]` or EOF.
 */
export async function parseSseStream(stream, onEvent) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const flushLines = (final = false) => {
    const lines = buffer.split(/\r?\n/);
    buffer = final ? '' : lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith(':')) continue;
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        onEvent(JSON.parse(payload));
      } catch {
        // Ignore malformed partial/non-JSON keepalive payloads
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      flushLines(true);
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    flushLines(false);
  }
}

/**
 * Compute linear-interpolated percentile `p` (0..100) for a numeric array.
 */
export function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const rank = (p / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sorted[low];
  const weight = rank - low;
  return sorted[low] * (1 - weight) + sorted[high] * weight;
}

function summarizeMetric(values) {
  if (!values.length) {
    return { min: 0, p50: 0, p95: 0, max: 0, mean: 0 };
  }
  const sum = values.reduce((acc, n) => acc + n, 0);
  const round2 = (n) => Math.round(n * 100) / 100;
  return {
    min: round2(Math.min(...values)),
    p50: round2(percentile(values, 50)),
    p95: round2(percentile(values, 95)),
    max: round2(Math.max(...values)),
    mean: round2(sum / values.length),
  };
}

/**
 * Run a single streaming chat completion request and collect timing + throughput metrics.
 */
export async function runSingleRequest({
  baseUrl,
  apiKey,
  model = DEFAULT_MODEL,
  prompt = DEFAULT_PROMPT,
  maxTokens = 256,
  temperature = 0.2,
  timeoutMs = 60000,
  extraBody = {},
  fetchImpl = globalThis.fetch,
} = {}) {
  const { baseUrl: resolvedBaseUrl, apiKey: resolvedApiKey } = resolveApiKey({ baseUrl, apiKey });
  const endpoint = `${resolvedBaseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (resolvedApiKey) {
    headers.Authorization = `Bearer ${resolvedApiKey}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);

  const startedAt = performance.now();
  let firstTokenAt = null;
  let chunkEvents = 0;
  let outputText = '';
  let usage = null;

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: maxTokens,
        temperature,
        stream: true,
        stream_options: { include_usage: true },
        ...extraBody,
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      return {
        ok: false,
        status: response.status,
        error: `HTTP ${response.status}${errorBody ? `: ${errorBody.slice(0, 200)}` : ''}`,
      };
    }

    if (!response.body) {
      return {
        ok: false,
        status: response.status,
        error: 'Response body is empty',
      };
    }

    await parseSseStream(response.body, (event) => {
      if (event.usage) {
        usage = event.usage;
      }
      const delta = event.choices?.[0]?.delta;
      const textPiece =
        typeof delta?.content === 'string'
          ? delta.content
          : typeof delta?.reasoning_content === 'string'
            ? delta.reasoning_content
            : '';

      if (textPiece.length > 0) {
        if (firstTokenAt === null) {
          firstTokenAt = performance.now();
        }
        chunkEvents += 1;
        outputText += textPiece;
      }
    });

    const finishedAt = performance.now();
    const totalMs = Math.max(0.01, finishedAt - startedAt);
    const ttftMs = firstTokenAt === null ? totalMs : Math.max(0.01, firstTokenAt - startedAt);

    const reportedCompletionTokens =
      typeof usage?.completion_tokens === 'number' && usage.completion_tokens > 0
        ? usage.completion_tokens
        : null;
    const estimatedTokens = chunkEvents > 0 ? chunkEvents : Math.max(1, Math.ceil(outputText.length / 4));
    const completionTokens = reportedCompletionTokens ?? estimatedTokens;
    const generationWindowSec = Math.max(0.001, (totalMs - ttftMs) / 1000);
    const tokPerSec =
      completionTokens > 1 && totalMs > ttftMs
        ? (completionTokens - 1) / generationWindowSec
        : completionTokens / (totalMs / 1000);

    return {
      ok: true,
      status: response.status,
      ttftMs: Math.round(ttftMs * 100) / 100,
      totalMs: Math.round(totalMs * 100) / 100,
      completionTokens,
      tokensEstimated: reportedCompletionTokens === null,
      tokPerSec: Math.round(tokPerSec * 100) / 100,
      outputChars: outputText.length,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err?.message || String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Aggregate per-run results into p50/p95 summary statistics.
 */
export function summarizeRuns(results) {
  const successful = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);

  return {
    runs: results.length,
    successful: successful.length,
    failed: failed.length,
    ttftMs: summarizeMetric(successful.map((r) => r.ttftMs)),
    totalMs: summarizeMetric(successful.map((r) => r.totalMs)),
    tokPerSec: summarizeMetric(successful.map((r) => r.tokPerSec)),
    totalCompletionTokens: successful.reduce((sum, r) => sum + r.completionTokens, 0),
  };
}

/**
 * Execute warmup requests followed by measured benchmark iterations.
 */
export async function runBenchmark(options = {}) {
  const {
    baseUrl,
    apiKey,
    model = DEFAULT_MODEL,
    prompt = DEFAULT_PROMPT,
    maxTokens = 256,
    temperature = 0.2,
    runs = 5,
    warmup = 1,
    concurrency = 1,
    timeoutMs = 60000,
    extraBody = {},
    fetchImpl = globalThis.fetch,
  } = options;

  const { baseUrl: resolvedBaseUrl, apiKey: resolvedApiKey } = resolveApiKey({ baseUrl, apiKey });

  const safeRuns = Math.max(1, Number(runs) || 1);
  const safeWarmup = Math.max(0, Number(warmup) || 0);
  const safeConcurrency = Math.max(1, Math.min(safeRuns, Number(concurrency) || 1));

  const requestOpts = {
    baseUrl: resolvedBaseUrl,
    apiKey: resolvedApiKey,
    model,
    prompt,
    maxTokens,
    temperature,
    timeoutMs,
    extraBody,
    fetchImpl,
  };

  for (let i = 0; i < safeWarmup; i += 1) {
    await runSingleRequest(requestOpts);
  }

  const results = new Array(safeRuns);
  let nextIdx = 0;

  const worker = async () => {
    while (true) {
      const current = nextIdx;
      nextIdx += 1;
      if (current >= safeRuns) break;
      results[current] = await runSingleRequest(requestOpts);
    }
  };

  await Promise.all(Array.from({ length: safeConcurrency }, () => worker()));

  return {
    config: {
      baseUrl: resolvedBaseUrl.replace(/\/+$/, ''),
      model,
      runs: safeRuns,
      warmup: safeWarmup,
      concurrency: safeConcurrency,
      maxTokens,
    },
    summary: summarizeRuns(results),
    results,
  };
}

/**
 * Render benchmark summary as a Markdown table.
 */
export function formatMarkdownTable(report) {
  const { config, summary } = report;
  const lines = [
    `### Benchmark: \`${config.model}\` @ \`${config.baseUrl}\``,
    '',
    `Runs: **${summary.successful}/${summary.runs}** succeeded (warmup: ${config.warmup}, concurrency: ${config.concurrency})`,
    '',
    '| Metric | min | p50 | p95 | max | mean |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    `| TTFT (ms) | ${summary.ttftMs.min} | ${summary.ttftMs.p50} | ${summary.ttftMs.p95} | ${summary.ttftMs.max} | ${summary.ttftMs.mean} |`,
    `| Total Latency (ms) | ${summary.totalMs.min} | ${summary.totalMs.p50} | ${summary.totalMs.p95} | ${summary.totalMs.max} | ${summary.totalMs.mean} |`,
    `| Throughput (tok/s) | ${summary.tokPerSec.min} | ${summary.tokPerSec.p50} | ${summary.tokPerSec.p95} | ${summary.tokPerSec.max} | ${summary.tokPerSec.mean} |`,
  ];

  const failures = report.results.filter((r) => !r.ok);
  if (failures.length > 0) {
    lines.push('', `Errors (${failures.length}): ${failures.map((f) => f.error).join('; ')}`);
  }
  return lines.join('\n');
}

export function formatJson(report) {
  return JSON.stringify(report, null, 2);
}
