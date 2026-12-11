# hemmingway-bench

[![Qwen4 35B Speed](https://cloud.hemmingway.io/benchmarks/badges/qwen4-35b-speed.svg)](https://cloud.hemmingway.io/benchmarks/)
[![Zero Data Retention](https://cloud.hemmingway.io/benchmarks/badges/cloud-zdr.svg)](https://cloud.hemmingway.io/)

Lightweight, zero-dependency Node.js CLI and library for measuring Time-To-First-Token (TTFT), end-to-end streaming latency, and token throughput (`tok/s`) on any OpenAI-compatible `/v1/chat/completions` endpoint — built with defaults for [Hemmingway Cloud](https://cloud.hemmingway.io/).

Prefer a browser-based test? Try the hosted [Hemmingway Cloud Speed Test](https://cloud.hemmingway.io/tools/speed-test/).

## Features

- **Zero runtime dependencies** — uses native Node.js `fetch` and `ReadableStream` (`Node >= 18`).
- **True streaming SSE telemetry** — measures Time-To-First-Token (`ttftMs`), end-to-end latency (`totalMs`), and generation throughput (`tok/s`).
- **Statistical summary** — computes `min`, `p50`, `p95`, `max`, and `mean` across runs, excluding configurable warmup requests.
- **Concurrency & output modes** — benchmark concurrent workers and emit either a Markdown summary table or machine-readable JSON.

## Quick Start

```bash
git clone https://github.com/lukeckprobierts/hemmingway-bench.git
cd hemmingway-bench
chmod +x bin/hemmingway-bench.mjs

export HEMMINGWAY_API_KEY="your_api_key"
node bin/hemmingway-bench.mjs --model qwen4-35b --runs 5
```

Or install globally / run via `npx`:

```bash
npx github:lukeckprobierts/hemmingway-bench --model qwen4-35b --runs 5 --format markdown
```

## Live Hemmingway Cloud Models

Default base URL: `https://cloud.hemmingway.io/v1` (see the full [Hemmingway Cloud Model Directory](https://cloud.hemmingway.io/models/)).

| Model ID | Purpose | Context | Max Output |
| --- | --- | ---: | ---: |
| `qwen4-35b` | Coding, reasoning, tool calling, 1M context | 1M | 64k |
| `hemmingway-1.5` | Natural prose & long-form writing | 256k | 32k |
| `hemmingway-1` | Everyday writing, replies, dialogue | 256k | 32k |
| `hemmingway-script` | Standard Fountain screenplays & dialogue | 256k | 32k |

## CLI Options

| Flag | Default | Description |
| --- | --- | --- |
| `--base-url <url>` | `$HEMMINGWAY_BASE_URL` or `https://cloud.hemmingway.io/v1` | OpenAI-compatible API base URL |
| `--api-key <key>` | Host-scoped (`$HEMMINGWAY_API_KEY` on `*.hemmingway.io`, `$OPENAI_API_KEY` on other hosts) | Bearer API key (explicit `--api-key` overrides on any host) |
| `--model <id>` | `qwen4-35b` | Model ID to benchmark |
| `--prompt <text>` | 120-word overview prompt | User prompt sent in each run |
| `--max-tokens <n>` | `256` | `max_tokens` per request |
| `--runs <n>` | `5` | Number of measured runs |
| `--warmup <n>` | `1` | Warmup requests excluded from summary |
| `--concurrency <n>` | `1` | Parallel worker count |
| `--timeout-ms <n>` | `60000` | Per-request timeout in milliseconds |
| `--format <type>` | `markdown` | `markdown` or `json` |

### Host-Scoped API Key Isolation

Environment variable lookup is strictly scoped to the target hostname so credentials are never sent to the wrong provider by mistake:

- **`hemmingway.io` / `*.hemmingway.io`** (including the default `https://cloud.hemmingway.io/v1`): reads `HEMMINGWAY_API_KEY`. If unset while `OPENAI_API_KEY` is set, the tool fails fast before making any network request.
- **Third-party hosts** (e.g. `https://api.openai.com/v1`): reads `OPENAI_API_KEY`. If unset while `HEMMINGWAY_API_KEY` is set, the tool fails fast before making any network request.
- **Explicit override**: passing `--api-key <key>` (or `options.apiKey` programmatically) always takes precedence on any host.

```bash
# Hemmingway Cloud (uses HEMMINGWAY_API_KEY)
export HEMMINGWAY_API_KEY="your_hemmingway_key"
node bin/hemmingway-bench.mjs --model qwen4-35b --runs 5

# OpenAI (uses OPENAI_API_KEY)
export OPENAI_API_KEY="your_openai_key"
node bin/hemmingway-bench.mjs --base-url https://api.openai.com/v1 --model gpt-4o-mini --runs 5
```

## Programmatic Usage

```js
import { runBenchmark, formatMarkdownTable } from 'hemmingway-bench';

const report = await runBenchmark({
  baseUrl: 'https://cloud.hemmingway.io/v1',
  apiKey: process.env.HEMMINGWAY_API_KEY,
  model: 'qwen4-35b',
  runs: 5,
  warmup: 1,
  concurrency: 2,
});

console.log(formatMarkdownTable(report));
```

## Testing

All tests run offline using `node:test` and an in-process mock HTTP SSE server:

```bash
npm test
```

## Links

- [Hemmingway Cloud](https://cloud.hemmingway.io/) — OpenAI-compatible inference API
- [Online Speed Test](https://cloud.hemmingway.io/tools/speed-test/) — Browser latency & throughput tester
- [OpenAI cURL, Node & Python Generator](https://cloud.hemmingway.io/tools/openai-curl-generator/) — Generate ready-to-run cURL, Node.js `fetch`, and Python SDK commands for streaming SSE and tool calling
- [Anthropic-to-OpenAI Payload & SDK Migrator](https://cloud.hemmingway.io/tools/anthropic-to-openai-migrator/) — Convert Anthropic `/v1/messages` payloads into OpenAI Chat Completions JSON, Node.js, Python, and cURL
- [Hemmingway](https://hemmingway.io/) — Writing app & desktop suite

## License

[MIT](LICENSE)
