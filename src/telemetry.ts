import type { LatencyPercentiles, ProviderMetrics, TelemetryEvent } from './types.js';

interface InternalProviderStats {
  requests: number;
  successes: number;
  failures: number;
  retries: number;
  circuitSkips: number;
  latenciesMs: number[];
}

function emptyPercentiles(): LatencyPercentiles {
  return { p50: 0, p95: 0, p99: 0, min: 0, max: 0, avg: 0 };
}

function computePercentiles(values: readonly number[]): LatencyPercentiles {
  if (values.length === 0) {
    return emptyPercentiles();
  }

  const sorted = [...values].sort((a, b) => a - b);
  const rank = (pct: number): number => {
    const idx = Math.ceil((pct / 100) * sorted.length) - 1;
    const clamped = Math.max(0, Math.min(sorted.length - 1, idx));
    return sorted[clamped]!;
  };

  let sum = 0;
  for (const v of sorted) {
    sum += v;
  }

  return {
    p50: rank(50),
    p95: rank(95),
    p99: rank(99),
    min: sorted[0]!,
    max: sorted[sorted.length - 1]!,
    avg: Number((sum / sorted.length).toFixed(2)),
  };
}

/**
 * Aggregates router telemetry events into per-provider reliability metrics and latency percentiles.
 */
export class MetricsCollector {
  private readonly providers = new Map<string, InternalProviderStats>();
  private totalExecutions = 0;
  private fallbackExecutions = 0;
  private failedExecutions = 0;

  /**
   * Bound handler convenience reference for passing directly to `onEvent`.
   */
  readonly listener = (event: TelemetryEvent): void => {
    this.handleEvent(event);
  };

  private getOrCreate(providerId: string): InternalProviderStats {
    let stats = this.providers.get(providerId);
    if (!stats) {
      stats = {
        requests: 0,
        successes: 0,
        failures: 0,
        retries: 0,
        circuitSkips: 0,
        latenciesMs: [],
      };
      this.providers.set(providerId, stats);
    }
    return stats;
  }

  handleEvent(event: TelemetryEvent): void {
    switch (event.type) {
      case 'attempt:start': {
        const stats = this.getOrCreate(event.providerId);
        stats.requests += 1;
        break;
      }
      case 'attempt:success': {
        const stats = this.getOrCreate(event.providerId);
        stats.successes += 1;
        stats.latenciesMs.push(event.durationMs);
        break;
      }
      case 'attempt:error': {
        const stats = this.getOrCreate(event.providerId);
        stats.failures += 1;
        stats.latenciesMs.push(event.durationMs);
        break;
      }
      case 'attempt:retry': {
        const stats = this.getOrCreate(event.providerId);
        stats.retries += 1;
        break;
      }
      case 'fallback:switch': {
        // Track circuit skips when a provider was bypassed without starting an attempt
        if (event.reason === 'circuit_open') {
          const stats = this.getOrCreate(event.fromProviderId);
          stats.circuitSkips += 1;
        }
        break;
      }
      case 'execution:complete': {
        this.totalExecutions += 1;
        if (event.fallbackUsed) {
          this.fallbackExecutions += 1;
        }
        break;
      }
      case 'execution:failed': {
        this.totalExecutions += 1;
        this.failedExecutions += 1;
        break;
      }
      case 'circuit:state_change':
        break;
    }
  }

  getProviderMetrics(providerId: string): ProviderMetrics {
    const stats = this.providers.get(providerId);
    if (!stats) {
      return {
        providerId,
        requests: 0,
        successes: 0,
        failures: 0,
        retries: 0,
        circuitSkips: 0,
        successRate: 0,
        latency: emptyPercentiles(),
      };
    }

    return {
      providerId,
      requests: stats.requests,
      successes: stats.successes,
      failures: stats.failures,
      retries: stats.retries,
      circuitSkips: stats.circuitSkips,
      successRate: stats.requests > 0 ? Number((stats.successes / stats.requests).toFixed(4)) : 0,
      latency: computePercentiles(stats.latenciesMs),
    };
  }

  getSnapshot(): {
    totalExecutions: number;
    fallbackExecutions: number;
    failedExecutions: number;
    providers: Record<string, ProviderMetrics>;
  } {
    const providers: Record<string, ProviderMetrics> = {};
    for (const providerId of this.providers.keys()) {
      providers[providerId] = this.getProviderMetrics(providerId);
    }

    return {
      totalExecutions: this.totalExecutions,
      fallbackExecutions: this.fallbackExecutions,
      failedExecutions: this.failedExecutions,
      providers,
    };
  }

  reset(): void {
    this.providers.clear();
    this.totalExecutions = 0;
    this.fallbackExecutions = 0;
    this.failedExecutions = 0;
  }
}
