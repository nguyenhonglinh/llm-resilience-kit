import { describe, expect, it } from 'vitest';
import { computeBackoffDelay, withRetry } from '../src/index.js';

describe('computeBackoffDelay', () => {
  const basePolicy = {
    baseDelayMs: 100,
    maxDelayMs: 1000,
    jitter: 'none' as const,
    respectRetryAfter: true,
  };

  it('computes capped exponential delay without jitter', () => {
    expect(computeBackoffDelay(1, basePolicy)).toBe(100);
    expect(computeBackoffDelay(2, basePolicy)).toBe(200);
    expect(computeBackoffDelay(3, basePolicy)).toBe(400);
    expect(computeBackoffDelay(5, basePolicy)).toBe(1000);
  });

  it('applies full and equal jitter deterministically', () => {
    expect(
      computeBackoffDelay(2, { ...basePolicy, jitter: 'full' }, undefined, () => 0.5),
    ).toBe(100);

    expect(
      computeBackoffDelay(2, { ...basePolicy, jitter: 'equal' }, undefined, () => 0.5),
    ).toBe(150);
  });

  it('respects Retry-After bounded by maxDelayMs', () => {
    expect(computeBackoffDelay(1, basePolicy, 450)).toBe(450);
    expect(computeBackoffDelay(1, basePolicy, 5000)).toBe(1000);
    expect(
      computeBackoffDelay(1, { ...basePolicy, respectRetryAfter: false }, 450),
    ).toBe(100);
  });
});

describe('withRetry', () => {
  it('retries transient errors and resolves on subsequent success', async () => {
    let calls = 0;
    const retryDelays: number[] = [];

    const result = await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) {
          throw { status: 503 };
        }
        return 'ok';
      },
      {
        policy: { maxAttempts: 3, baseDelayMs: 5, maxDelayMs: 20, jitter: 'none' },
        onRetry: ({ delayMs }) => retryDelays.push(delayMs),
      },
    );

    expect(result).toEqual({ value: 'ok', attempts: 3 });
    expect(calls).toBe(3);
    expect(retryDelays).toEqual([5, 10]);
  });

  it('stops immediately on non-retryable client errors', async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw { status: 400 };
        },
        { policy: { maxAttempts: 4, baseDelayMs: 5 } },
      ),
    ).rejects.toEqual({ status: 400 });

    expect(calls).toBe(1);
  });

  it('aborts retry sleep when AbortSignal is triggered', async () => {
    const controller = new AbortController();
    let calls = 0;

    setTimeout(() => controller.abort(new Error('cancelled')), 10);

    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw { status: 500 };
        },
        {
          policy: { maxAttempts: 3, baseDelayMs: 200, jitter: 'none' },
          signal: controller.signal,
        },
      ),
    ).rejects.toThrow('cancelled');

    expect(calls).toBe(1);
  });
});
