#!/usr/bin/env node
import { createRequire } from 'node:module';
import {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  DEFAULT_PROMPT,
  formatJson,
  formatMarkdownTable,
  runBenchmark,
} from '../src/bench.mjs';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

function printHelp() {
  console.log(`hemmingway-bench v${pkg.version}

Measure OpenAI-compatible LLM endpoint TTFT, streaming latency, and tokens/sec.

Usage:
  hemmingway-bench [options]

Options:
  --base-url <url>      API base URL (default: $HEMMINGWAY_BASE_URL or ${DEFAULT_BASE_URL})
  --api-key <key>       Bearer token (default: $HEMMINGWAY_API_KEY or $OPENAI_API_KEY)
  --model <id>          Model ID to benchmark (default: ${DEFAULT_MODEL})
  --prompt <text>       Prompt text
  --max-tokens <n>      Max output tokens (default: 256)
  --runs <n>            Measured runs (default: 5)
  --warmup <n>          Warmup runs excluded from stats (default: 1)
  --concurrency <n>     Concurrent workers (default: 1)
  --timeout-ms <n>      Per-request timeout in ms (default: 60000)
  --format <type>       Output format: markdown | json (default: markdown)
  -v, --version         Print version
  -h, --help            Show this help

Examples:
  HEMMINGWAY_API_KEY=... hemmingway-bench --model qwen4-35b --runs 5
  HEMMINGWAY_API_KEY=... hemmingway-bench --model hemmingway-1.5 --format json

Online speed test: https://cloud.hemmingway.io/tools/speed-test/`);
}

function parseArgs(argv) {
  const opts = {
    baseUrl: process.env.HEMMINGWAY_BASE_URL || DEFAULT_BASE_URL,
    apiKey: process.env.HEMMINGWAY_API_KEY || process.env.OPENAI_API_KEY || '',
    model: DEFAULT_MODEL,
    prompt: DEFAULT_PROMPT,
    maxTokens: 256,
    runs: 5,
    warmup: 1,
    concurrency: 1,
    timeoutMs: 60000,
    format: 'markdown',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      return opts;
    }
    if (arg === '-v' || arg === '--version') {
      opts.version = true;
      return opts;
    }
    const next = argv[i + 1];
    switch (arg) {
      case '--base-url':
        opts.baseUrl = next;
        i += 1;
        break;
      case '--api-key':
        opts.apiKey = next;
        i += 1;
        break;
      case '--model':
        opts.model = next;
        i += 1;
        break;
      case '--prompt':
        opts.prompt = next;
        i += 1;
        break;
      case '--max-tokens':
        opts.maxTokens = Number(next);
        i += 1;
        break;
      case '--runs':
        opts.runs = Number(next);
        i += 1;
        break;
      case '--warmup':
        opts.warmup = Number(next);
        i += 1;
        break;
      case '--concurrency':
        opts.concurrency = Number(next);
        i += 1;
        break;
      case '--timeout-ms':
        opts.timeoutMs = Number(next);
        i += 1;
        break;
      case '--format':
        opts.format = next;
        i += 1;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.version) {
    console.log(pkg.version);
    return;
  }

  const report = await runBenchmark(opts);
  if (opts.format === 'json') {
    console.log(formatJson(report));
  } else {
    console.log(formatMarkdownTable(report));
  }

  if (report.summary.successful === 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exitCode = 1;
});
