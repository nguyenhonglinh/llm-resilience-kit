import { TimeoutError } from './errors.js';

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) {
    return reason;
  }
  const error = new Error(typeof reason === 'string' ? reason : 'Operation was aborted');
  error.name = 'AbortError';
  return error;
}

/**
 * Runs an async operation with a hard timeout budget and optional parent AbortSignal propagation.
 * Cleans up timers and event listeners regardless of outcome.
 */
export async function withTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parentSignal?: AbortSignal,
  providerId?: string,
): Promise<T> {
  if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) {
    throw new RangeError(`timeoutMs must be a positive finite number, got ${timeoutMs}`);
  }

  if (parentSignal?.aborted) {
    throw createAbortError(parentSignal.reason);
  }

  const controller = new AbortController();
  let timedOut = false;

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const cleanup = (): void => {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    };

    const onParentAbort = (): void => {
      const reason = createAbortError(parentSignal?.reason);
      controller.abort(reason);
      if (!settled) {
        settled = true;
        cleanup();
        reject(reason);
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      const err = new TimeoutError(timeoutMs, providerId);
      controller.abort(err);
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    }, timeoutMs);

    if (parentSignal) {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }

    Promise.resolve()
      .then(() => fn(controller.signal))
      .then(
        (value) => {
          if (!settled) {
            settled = true;
            cleanup();
            resolve(value);
          }
        },
        (error: unknown) => {
          if (!settled) {
            settled = true;
            cleanup();
            if (timedOut) {
              reject(new TimeoutError(timeoutMs, providerId, { cause: error }));
              return;
            }
            if (parentSignal?.aborted) {
              reject(createAbortError(parentSignal.reason));
              return;
            }
            reject(error);
          }
        },
      );
  });
}
