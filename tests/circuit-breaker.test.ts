import { describe, expect, it } from 'vitest';
import { CircuitBreaker, type CircuitState } from '../src/index.js';

describe('CircuitBreaker', () => {
  it('opens after failureThreshold and blocks requests until resetTimeoutMs', () => {
    let now = 1000;
    const transitions: Array<[CircuitState, CircuitState]> = [];
    const breaker = new CircuitBreaker({
      failureThreshold: 2,
      resetTimeoutMs: 500,
      halfOpenMaxRequests: 1,
      successThreshold: 2,
      clock: () => now,
      onStateChange: (from, to) => transitions.push([from, to]),
    });

    expect(breaker.tryAcquire()).toBe(true);
    breaker.recordFailure();
    expect(breaker.getState()).toBe('closed');

    expect(breaker.tryAcquire()).toBe(true);
    breaker.recordFailure();
    expect(breaker.getState()).toBe('open');
    expect(breaker.tryAcquire()).toBe(false);
    expect(breaker.getSnapshot().nextAttemptAt).toBe(1500);
    expect(transitions).toEqual([['closed', 'open']]);

    now = 1499;
    expect(breaker.tryAcquire()).toBe(false);

    now = 1500;
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.getState()).toBe('half_open');
    // Limit half-open concurrency to 1
    expect(breaker.tryAcquire()).toBe(false);

    breaker.recordSuccess();
    expect(breaker.getState()).toBe('half_open');

    expect(breaker.tryAcquire()).toBe(true);
    breaker.recordSuccess();
    expect(breaker.getState()).toBe('closed');
    expect(transitions).toEqual([
      ['closed', 'open'],
      ['open', 'half_open'],
      ['half_open', 'closed'],
    ]);
  });

  it('re-opens immediately on a half-open failure', () => {
    let now = 0;
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      resetTimeoutMs: 100,
      clock: () => now,
    });

    expect(breaker.tryAcquire()).toBe(true);
    breaker.recordFailure();
    expect(breaker.getState()).toBe('open');

    now = 100;
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.getState()).toBe('half_open');

    breaker.recordFailure();
    expect(breaker.getState()).toBe('open');
    expect(breaker.getSnapshot().nextAttemptAt).toBe(200);
  });

  it('releases half-open probe slot without tripping on releaseWithoutTrip', () => {
    let now = 0;
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      resetTimeoutMs: 100,
      halfOpenMaxRequests: 1,
      clock: () => now,
    });

    breaker.tryAcquire();
    breaker.recordFailure();
    now = 100;

    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.tryAcquire()).toBe(false);
    breaker.releaseWithoutTrip();
    expect(breaker.getState()).toBe('half_open');
    expect(breaker.tryAcquire()).toBe(true);
  });
});
