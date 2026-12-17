# llm-resilience-kit

**Zero-dependency TypeScript resilience layer for production LLM calls: jittered retries, per-provider circuit breakers, multi-model fallback, and latency telemetry.**

[![CI](https://github.com/nguyenhonglinh/llm-resilience-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/nguyenhonglinh/llm-resilience-kit/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-2ea44f?style=flat-square)
![Node](https://img.shields.io/badge/Node-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square)

---

## Architecture

```mermaid
flowchart LR
    Req["Caller Request"] --> Router["ResilientLLMRouter"]
    Router --> CB{"Circuit Breaker"}
    CB -- "open" --> Fallback["Next Provider"]
    CB -- "closed / half-open" --> Retry["Retry Policy & Jitter"]
    Retry --> Timeout["Timeout & AbortSignal"]
    Timeout --> Provider["Provider Invoke"]
    Provider -- "success" --> Telemetry["MetricsCollector"]
    Provider -- "429 / 5xx / timeout" --> Classify["Error Classifier"]
    Classify -- "retryable" --> Retry
    Classify -- "exhausted" --> Fallback
    Fallback --> Telemetry
```

---

## Features

- **Error Classification:** Separates transient upstream faults (`429`, `408`, `5xx`, network resets, timeouts) from caller errors (`4xx`, `AbortError`) and parses `Retry-After` headers automatically.
- **Bounded Backoff & Jitter:** Exponential backoff with `full`, `equal`, or `none` jitter strategies and `AbortSignal`-aware sleep cancellation.
- **Per-Provider Circuit Breaker:** Three-state state machine (`closed`, `open`, `half_open`) with configurable failure thresholds, cooldown windows, and half-open probe concurrency limits.
- **Multi-Model Fallback:** Routes sequentially across prioritized providers, skipping open circuits immediately and recording full attempt history.
- **Structured Output Guard:** Extracts JSON from fenced markdown or prose-wrapped responses and validates payloads via Zod-compatible `safeParse` schemas or custom validators without tripping circuit breakers on malformed model text.
- **Latency Telemetry:** Streams typed lifecycle events into `MetricsCollector` to track request counts, retry rates, circuit skips, and `p50` / `p95` / `p99` latencies per provider.

---

## Quick Start

```ts
import {
  MetricsCollector,
  ResilientLLMRouter,
} from 'llm-resilience-kit';

const metrics = new MetricsCollector();

const router = new ResilientLLMRouter<string, string>({
  defaultTimeoutMs: 15_000,
  defaultRetry: {
    maxAttempts: 3,
    baseDelayMs: 250,
    maxDelayMs: 5_000,
    jitter: 'full',
  },
  defaultCircuitBreaker: {
    failureThreshold: 5,
    resetTimeoutMs: 30_000,
    halfOpenMaxRequests: 1,
    successThreshold: 2,
  },
  onEvent: metrics.listener,
  providers: [
    {
      id: 'openai:gpt-4o',
      invoke: async (prompt, { signal }) => callOpenAI(prompt, signal),
    },
    {
      id: 'anthropic:claude-sonnet',
      invoke: async (prompt, { signal }) => callAnthropic(prompt, signal),
    },
  ],
});

const result = await router.execute('Summarize incident #418 root cause.');
console.log(result.providerId, result.fallbackUsed, result.output);
console.log(metrics.getSnapshot());
```

---

## Structured Output Guard

`parseStructuredOutput` isolates JSON payloads from markdown fences or surrounding text and validates against any Zod schema or custom validator function. Throwing `SchemaValidationError` triggers retries inside `ResilientLLMRouter` without penalizing provider circuit health.

```ts
import { parseStructuredOutput } from 'llm-resilience-kit';
import { z } from 'zod';

const IncidentSchema = z.object({
  severity: z.enum(['low', 'medium', 'high']),
  summary: z.string(),
});

const parsed = parseStructuredOutput(rawModelOutput, IncidentSchema);
```

---

## Telemetry & Metrics

Subscribe to `onEvent` directly or attach `MetricsCollector` to inspect live health and percentiles:

```ts
const snapshot = metrics.getSnapshot();
// {
//   totalExecutions: 120,
//   fallbackExecutions: 4,
//   failedExecutions: 0,
//   providers: {
//     'openai:gpt-4o': {
//       requests: 124,
//       successes: 116,
//       failures: 8,
//       retries: 4,
//       circuitSkips: 2,
//       successRate: 0.9355,
//       latency: { p50: 412, p95: 980, p99: 1420, min: 190, max: 1650, avg: 478.2 }
//     }
//   }
// }

const health = router.getHealth();
```

---

## Design Decisions

- **Caller faults do not trigger fallback or trip circuits.** HTTP `4xx` errors and explicit `AbortError` cancellations fail fast so invalid prompts do not cascade across backup providers or degrade circuit state.
- **Schema drift retries locally.** `SchemaValidationError` is classified as retryable with `tripsCircuit: false`, distinguishing model formatting slips from upstream availability outages.
- **Zero runtime dependencies.** Built exclusively on standard Web APIs (`AbortController`, `AbortSignal`, `Headers`) and ES2022 TypeScript.

---

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
npm run example
```

---

## License

MIT — [Linh Hong Nguyen](mailto:nguyenhonglinh.hus@gmail.com)
