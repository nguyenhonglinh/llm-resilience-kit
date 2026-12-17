# Changelog

## 0.1.0 - 2026-12-17

- Initial release of `llm-resilience-kit`.
- Added `ResilientLLMRouter` for prioritized multi-provider fallback with per-provider resilience policies.
- Added `CircuitBreaker` (`closed`, `open`, `half_open`) with configurable failure thresholds, cooldown windows, and half-open probe limits.
- Added `withRetry` and `computeBackoffDelay` supporting `full`, `equal`, and `none` jitter plus `Retry-After` header parsing.
- Added `withTimeout` with `AbortSignal` propagation and cleanup.
- Added `classifyError` to distinguish transient upstream faults from caller `4xx` errors and `AbortError` cancellations.
- Added `parseStructuredOutput` and `extractJson` for schema-guarded JSON extraction without tripping circuit breakers.
- Added `MetricsCollector` for typed lifecycle telemetry and `p50` / `p95` / `p99` latency percentiles.
