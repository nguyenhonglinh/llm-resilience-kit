import { describe, expect, it } from 'vitest';
import {
  AllProvidersFailedError,
  MetricsCollector,
  ResilientLLMRouter,
  SchemaValidationError,
} from '../src/index.js';

describe('ResilientLLMRouter', () => {
  it('retries primary provider and returns primary result when transient failure recovers', async () => {
    const metrics = new MetricsCollector();
    let calls = 0;

    const router = new ResilientLLMRouter<string, string>({
      defaultRetry: { maxAttempts: 3, baseDelayMs: 5, jitter: 'none' },
      onEvent: metrics.listener,
      providers: [
        {
          id: 'primary',
          async invoke(prompt) {
            calls += 1;
            if (calls === 1) {
              throw { status: 503 };
            }
            return `ok:${prompt}`;
          },
        },
        {
          id: 'secondary',
          async invoke() {
            throw new Error('Should not reach secondary');
          },
        },
      ],
    });

    const res = await router.execute('hello');
    expect(res.providerId).toBe('primary');
    expect(res.fallbackUsed).toBe(false);
    expect(res.output).toBe('ok:hello');
    expect(res.attempts).toHaveLength(2);

    const primaryStats = metrics.getProviderMetrics('primary');
    expect(primaryStats.requests).toBe(2);
    expect(primaryStats.successes).toBe(1);
    expect(primaryStats.failures).toBe(1);
    expect(primaryStats.retries).toBe(1);
  });

  it('falls back to secondary provider and opens primary circuit after threshold', async () => {
    let now = 1000;
    const metrics = new MetricsCollector();
    let primaryCalls = 0;
    let secondaryCalls = 0;

    const router = new ResilientLLMRouter<string, string>({
      clock: () => now,
      defaultRetry: { maxAttempts: 1 },
      defaultCircuitBreaker: { failureThreshold: 2, resetTimeoutMs: 5000, successThreshold: 1 },
      onEvent: metrics.listener,
      providers: [
        {
          id: 'openai',
          async invoke() {
            primaryCalls += 1;
            throw { status: 502 };
          },
        },
        {
          id: 'anthropic',
          async invoke(input) {
            secondaryCalls += 1;
            return `fallback:${input}`;
          },
        },
      ],
    });

    const r1 = await router.execute('req-1');
    expect(r1.providerId).toBe('anthropic');
    expect(r1.fallbackUsed).toBe(true);
    expect(router.getHealth()['openai']?.state).toBe('closed');

    const r2 = await router.execute('req-2');
    expect(r2.providerId).toBe('anthropic');
    expect(router.getHealth()['openai']?.state).toBe('open');

    // Third execution should skip openai immediately without invoking it
    const r3 = await router.execute('req-3');
    expect(r3.providerId).toBe('anthropic');
    expect(primaryCalls).toBe(2);
    expect(secondaryCalls).toBe(3);
    expect(r3.attempts[0]?.skipped).toBe(true);
    expect(r3.attempts[0]?.classification?.category).toBe('circuit_open');
    expect(metrics.getProviderMetrics('openai').circuitSkips).toBe(1);

    // Advance time past resetTimeoutMs and verify half-open recovery
    now += 5000;
    expect(router.getHealth()['openai']?.state).toBe('half_open');
  });

  it('fails fast on 4xx client errors without falling back by default', async () => {
    let secondaryInvoked = false;

    const router = new ResilientLLMRouter<string, string>({
      defaultRetry: { maxAttempts: 3, baseDelayMs: 5 },
      providers: [
        {
          id: 'openai',
          async invoke() {
            throw { status: 400 };
          },
        },
        {
          id: 'anthropic',
          async invoke() {
            secondaryInvoked = true;
            return 'unused';
          },
        },
      ],
    });

    await expect(router.execute('bad prompt')).rejects.toBeInstanceOf(AllProvidersFailedError);
    expect(secondaryInvoked).toBe(false);
  });

  it('retries schema validation errors without tripping the circuit breaker', async () => {
    let calls = 0;

    const router = new ResilientLLMRouter<string, string>({
      defaultRetry: { maxAttempts: 2, baseDelayMs: 5, jitter: 'none' },
      defaultCircuitBreaker: { failureThreshold: 1 },
      providers: [
        {
          id: 'openai',
          async invoke() {
            calls += 1;
            if (calls === 1) {
              throw new SchemaValidationError('bad json', ['invalid'], '{bad');
            }
            return 'valid';
          },
        },
      ],
    });

    const result = await router.execute('prompt');
    expect(result.output).toBe('valid');
    expect(calls).toBe(2);
    expect(router.getHealth()['openai']?.state).toBe('closed');
    expect(router.getHealth()['openai']?.failureCount).toBe(0);
  });

  it('throws AllProvidersFailedError containing full attempt history when all providers fail', async () => {
    const router = new ResilientLLMRouter<string, string>({
      defaultRetry: { maxAttempts: 2, baseDelayMs: 2, jitter: 'none' },
      providers: [
        {
          id: 'p1',
          async invoke() {
            throw { status: 503 };
          },
        },
        {
          id: 'p2',
          async invoke() {
            throw { status: 500 };
          },
        },
      ],
    });

    let caught: unknown;
    try {
      await router.execute('test');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AllProvidersFailedError);
    const agg = caught as AllProvidersFailedError;
    expect(agg.attempts).toHaveLength(4);
    expect(agg.attempts.map((a) => a.providerId)).toEqual(['p1', 'p1', 'p2', 'p2']);
  });
});
