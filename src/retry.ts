import { classifyError } from './errors.js';
import type { ErrorClassification, RetryPolicy } from './types.js';

export const DEFAULT_RETRY_POLICY: Required<RetryPolicy> = {
  maxAttempts: 3,
  baseDelayMs: 250,
  maxDelayMs: 10_000,
  jitter: 'full',
  respectRetryAfter: true,
};

export interface RetryOptions {
  policy?: RetryPolicy;
  signal?: AbortSignal;
  random?: () => number;
  onAttemptStart?: (attempt: number) => void;
  onRetry?: (info: {
    attempt: number;
    delayMs: number;
    error: unknown;
    classification: ErrorClassification;
  }) => void;
  onAttemptFailure?: (info: {
    attempt: number;
    error: unknown;
    classification: ErrorClassification;
  }) => void;
}

/**
 * Computes exponential backoff delay with configurable jitter and Retry-After support.
 * Attempt is 1-based (attempt=1 represents delay after the first failed try).
 */
export function computeBackoffDelay(
  attempt: number,
  policy: Required<Pick<RetryPolicy, 'baseDelayMs' | 'maxDelayMs' | 'jitter' | 'respectRetryAfter'>>,
  retryAfterMs?: number,
  random: () => number = Math.random,
): number {
  if (policy.respectRetryAfter && retryAfterMs !== undefined && retryAfterMs >= 0) {
    return Math.min(policy.maxDelayMs, retryAfterMs);
  }

  const exponent = Math.max(0, attempt - 1);
  const expDelay = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** exponent);

  if (expDelay <= 0) {
    return 0;
  }

  switch (policy.jitter) {
    case 'none':
      return expDelay;
    case 'full':
      return Math.floor(random() * expDelay);
    case 'equal': {
      const half = expDelay / 2;
      return Math.floor(half + random() * half);
    }
  }
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) {
    return reason;
  }
  const err = new Error(typeof reason === 'string' ? reason : 'Operation was aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Abort-aware async delay.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal.reason));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(createAbortError(signal?.reason));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Executes an operation with bounded retries on transient failures.
 */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<{ value: T; attempts: number }> {
  const policy: Required<RetryPolicy> = {
    ...DEFAULT_RETRY_POLICY,
    ...options.policy,
  };

  if (policy.maxAttempts < 1) {
    throw new RangeError(`maxAttempts must be at least 1, got ${policy.maxAttempts}`);
  }

  let lastError: unknown;

  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      throw createAbortError(options.signal.reason);
    }

    options.onAttemptStart?.(attempt);

    try {
      const value = await fn(attempt);
      return { value, attempts: attempt };
    } catch (error) {
      lastError = error;
      const classification = classifyError(error);
      options.onAttemptFailure?.({ attempt, error, classification });

      const hasMoreAttempts = attempt < policy.maxAttempts;
      if (!classification.retryable || !hasMoreAttempts || options.signal?.aborted) {
        throw error;
      }

      const delayMs = computeBackoffDelay(attempt, policy, classification.retryAfterMs, options.random);
      options.onRetry?.({ attempt, delayMs, error, classification });
      await sleep(delayMs, options.signal);
    }
  }

  throw lastError;
}
