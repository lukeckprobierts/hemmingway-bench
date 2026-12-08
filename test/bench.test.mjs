import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  formatJson,
  formatMarkdownTable,
  parseSseStream,
  percentile,
  runBenchmark,
  runSingleRequest,
} from '../src/bench.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../bin/hemmingway-bench.mjs');

function startMockSseServer({ ttftDelayMs = 20, tokenDelayMs = 5, tokens = ['Hello', ' world', ' from', ' Hemmingway', '!'], failStatus = null } = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    requests.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: bodyText ? JSON.parse(bodyText) : null,
    });

    if (failStatus) {
      res.writeHead(failStatus, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Mock failure' } }));
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    await new Promise((r) => setTimeout(r, ttftDelayMs));

    for (let i = 0; i < tokens.length; i += 1) {
      const payload = JSON.stringify({
        id: 'chatcmpl-mock',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { content: tokens[i] }, finish_reason: null }],
      });
      res.write(`data: ${payload}\n\n`);
      if (i < tokens.length - 1) {
        await new Promise((r) => setTimeout(r, tokenDelayMs));
      }
    }

    res.write(
      `data: ${JSON.stringify({
        id: 'chatcmpl-mock',
        object: 'chat.completion.chunk',
        choices: [],
        usage: { prompt_tokens: 12, completion_tokens: tokens.length, total_tokens: 12 + tokens.length },
      })}\n\n`,
    );
    res.write('data: [DONE]\n\n');
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('parseSseStream handles split chunks and CRLF', async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\r\n\r'));
      controller.enqueue(encoder.encode('\ndata: {"choices":[{"delta":{"content":"!"}}]}\n\ndata: [DONE]\n\n'));
      controller.close();
    },
  });

  const events = [];
  await parseSseStream(stream, (e) => events.push(e));
  assert.equal(events.length, 2);
  assert.equal(events[0].choices[0].delta.content, 'Hi');
  assert.equal(events[1].choices[0].delta.content, '!');
});

test('percentile interpolates sorted samples accurately', () => {
  assert.equal(percentile([], 50), 0);
  assert.equal(percentile([42], 95), 42);
  assert.equal(percentile([10, 20, 30, 40], 50), 25);
  assert.equal(percentile([10, 20, 30, 40, 50], 95), 48);
});

test('runSingleRequest measures TTFT, total latency, and throughput against mock SSE server', async () => {
  const srv = await startMockSseServer({ ttftDelayMs: 25, tokenDelayMs: 6, tokens: ['a', 'b', 'c', 'd', 'e'] });
  try {
    const res = await runSingleRequest({
      baseUrl: srv.baseUrl,
      apiKey: 'hm_test_key',
      model: 'qwen4-35b',
      prompt: 'Ping',
      maxTokens: 64,
    });

    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(res.completionTokens, 5);
    assert.equal(res.tokensEstimated, false);
    assert.ok(res.ttftMs >= 15, `expected ttftMs >= 15, got ${res.ttftMs}`);
    assert.ok(res.totalMs > res.ttftMs, `expected totalMs > ttftMs (${res.totalMs} <= ${res.ttftMs})`);
    assert.ok(res.tokPerSec > 0, `expected tokPerSec > 0, got ${res.tokPerSec}`);

    assert.equal(srv.requests.length, 1);
    assert.equal(srv.requests[0].url, '/v1/chat/completions');
    assert.equal(srv.requests[0].headers.authorization, 'Bearer hm_test_key');
    assert.equal(srv.requests[0].body.model, 'qwen4-35b');
    assert.equal(srv.requests[0].body.stream, true);
  } finally {
    await srv.close();
  }
});

test('runBenchmark excludes warmup, supports concurrency, and formats markdown + JSON', async () => {
  const srv = await startMockSseServer({ ttftDelayMs: 15, tokenDelayMs: 4, tokens: ['one', 'two', 'three', 'four'] });
  try {
    const report = await runBenchmark({
      baseUrl: srv.baseUrl,
      apiKey: 'hm_test_key',
      model: 'hemmingway-1.5',
      runs: 4,
      warmup: 1,
      concurrency: 2,
    });

    assert.equal(srv.requests.length, 5);
    assert.equal(report.summary.runs, 4);
    assert.equal(report.summary.successful, 4);
    assert.equal(report.summary.failed, 0);
    assert.equal(report.summary.totalCompletionTokens, 16);

    const md = formatMarkdownTable(report);
    assert.match(md, /hemmingway-1\.5/);
    assert.match(md, /TTFT \(ms\)/);
    assert.match(md, /Throughput \(tok\/s\)/);

    const parsed = JSON.parse(formatJson(report));
    assert.equal(parsed.config.model, 'hemmingway-1.5');
    assert.equal(parsed.summary.successful, 4);
  } finally {
    await srv.close();
  }
});

test('runSingleRequest reports HTTP errors cleanly without throwing', async () => {
  const srv = await startMockSseServer({ failStatus: 401 });
  try {
    const res = await runSingleRequest({
      baseUrl: srv.baseUrl,
      apiKey: 'bad_key',
      model: 'qwen4-35b',
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 401);
    assert.match(res.error, /HTTP 401/);
  } finally {
    await srv.close();
  }
});

test('CLI outputs valid JSON against mock server and prints help', async () => {
  const helpOut = await execFileAsync(process.execPath, [CLI_PATH, '--help']);
  assert.match(helpOut.stdout, /cloud\.hemmingway\.io\/tools\/speed-test/);

  const srv = await startMockSseServer({ ttftDelayMs: 10, tokenDelayMs: 2 });
  try {
    const { stdout } = await execFileAsync(process.execPath, [
      CLI_PATH,
      '--base-url',
      srv.baseUrl,
      '--api-key',
      'test',
      '--model',
      'qwen4-35b',
      '--runs',
      '2',
      '--warmup',
      '0',
      '--format',
      'json',
    ]);
    const data = JSON.parse(stdout);
    assert.equal(data.summary.runs, 2);
    assert.equal(data.summary.successful, 2);
  } finally {
    await srv.close();
  }
});
