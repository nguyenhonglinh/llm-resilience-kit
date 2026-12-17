import { CircuitBreaker } from './circuit-breaker.js';
import { AllProvidersFailedError, CircuitOpenError, classifyError } from './errors.js';
import { withRetry } from './retry.js';
import { withTimeout } from './timeout.js';
import type {
  AttemptRecord,
  CircuitSnapshot,
  ExecuteOptions,
  ExecutionResult,
  ProviderTarget,
  RetryPolicy,
  RouterOptions,
  TelemetryEvent,
  TelemetryHandler,
} from './types.js';

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Orchestrates LLM invocations across prioritized providers with per-provider circuit breakers,
 * bounded jittered retries, timeout enforcement, and structured telemetry.
 */
export class ResilientLLMRouter<TInput, TOutput> {
  private readonly providers: readonly ProviderTarget<TInput, TOutput>[];
  private readonly defaultTimeoutMs: number;
  private readonly defaultRetry: RetryPolicy | undefined;
  private readonly fallbackOnClientError: boolean;
  private readonly onEvent: TelemetryHandler | undefined;
  private readonly clock: () => number;
  private readonly random: () => number;
  private readonly breakers = new Map<string, CircuitBreaker>();

  constructor(options: RouterOptions<TInput, TOutput>) {
    if (options.providers.length === 0) {
      throw new RangeError('ResilientLLMRouter requires at least one provider');
    }

    this.providers = [...options.providers];
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.defaultRetry = options.defaultRetry;
    this.fallbackOnClientError = options.fallbackOnClientError ?? false;
    this.onEvent = options.onEvent;
    this.clock = options.clock ?? (() => Date.now());
    this.random = options.random ?? Math.random;

    for (const provider of this.providers) {
      if (this.breakers.has(provider.id)) {
        throw new RangeError(`Duplicate provider id: "${provider.id}"`);
      }

      const breaker = new CircuitBreaker({
        ...options.defaultCircuitBreaker,
        ...provider.circuitBreaker,
        clock: this.clock,
        onStateChange: (from, to) => {
          this.emit({
            type: 'circuit:state_change',
            timestamp: this.clock(),
            providerId: provider.id,
            from,
            to,
          });
        },
      });

      this.breakers.set(provider.id, breaker);
    }
  }

  private emit(event: TelemetryEvent): void {
    this.onEvent?.(event);
  }

  async execute(input: TInput, options: ExecuteOptions = {}): Promise<ExecutionResult<TOutput>> {
    const executionStartedAt = this.clock();
    const attempts: AttemptRecord[] = [];

    for (let i = 0; i < this.providers.length; i++) {
      const provider = this.providers[i]!;
      const nextProvider = this.providers[i + 1];
      const fallbackUsed = i > 0;

      if (options.signal?.aborted) {
        const abortErr =
          options.signal.reason instanceof Error
            ? options.signal.reason
            : Object.assign(new Error('Operation was aborted'), { name: 'AbortError' });
        this.emit({
          type: 'execution:failed',
          timestamp: this.clock(),
          totalDurationMs: Math.max(0, this.clock() - executionStartedAt),
          attemptCount: attempts.length,
          error: abortErr,
        });
        throw abortErr;
      }

      const breaker = this.breakers.get(provider.id)!;
      if (!breaker.tryAcquire()) {
        const snapshot = breaker.getSnapshot();
        const openErr = new CircuitOpenError(provider.id, snapshot.nextAttemptAt ?? this.clock());
        attempts.push({
          providerId: provider.id,
          attempt: 0,
          durationMs: 0,
          success: false,
          skipped: true,
          error: openErr,
          classification: {
            category: 'circuit_open',
            retryable: false,
            tripsCircuit: false,
          },
        });

        if (nextProvider) {
          this.emit({
            type: 'fallback:switch',
            timestamp: this.clock(),
            fromProviderId: provider.id,
            toProviderId: nextProvider.id,
            reason: 'circuit_open',
          });
        }
        continue;
      }

      const timeoutMs = options.timeoutMs ?? provider.timeoutMs ?? this.defaultTimeoutMs;
      const retryPolicy: RetryPolicy = {
        ...this.defaultRetry,
        ...provider.retry,
      };

      let attemptStartedAt = this.clock();

      try {
        const { value, attempts: providerAttempts } = await withRetry(
          async (attempt) => {
            attemptStartedAt = this.clock();
            this.emit({
              type: 'attempt:start',
              timestamp: attemptStartedAt,
              providerId: provider.id,
              attempt,
            });

            const result = await withTimeout(
              (signal) => provider.invoke(input, { providerId: provider.id, attempt, signal }),
              timeoutMs,
              options.signal,
              provider.id,
            );

            const durationMs = Math.max(0, this.clock() - attemptStartedAt);
            attempts.push({
              providerId: provider.id,
              attempt,
              durationMs,
              success: true,
            });

            this.emit({
              type: 'attempt:success',
              timestamp: this.clock(),
              providerId: provider.id,
              attempt,
              durationMs,
            });

            return result;
          },
          {
            policy: retryPolicy,
            ...(options.signal !== undefined ? { signal: options.signal } : {}),
            random: this.random,
            onAttemptFailure: ({ attempt, error, classification }) => {
              const durationMs = Math.max(0, this.clock() - attemptStartedAt);
              attempts.push({
                providerId: provider.id,
                attempt,
                durationMs,
                success: false,
                error,
                classification,
              });

              this.emit({
                type: 'attempt:error',
                timestamp: this.clock(),
                providerId: provider.id,
                attempt,
                durationMs,
                category: classification.category,
                retryable: classification.retryable,
                error,
              });
            },
            onRetry: ({ attempt, delayMs, error, classification }) => {
              this.emit({
                type: 'attempt:retry',
                timestamp: this.clock(),
                providerId: provider.id,
                attempt,
                delayMs,
                category: classification.category,
                error,
              });
            },
          },
        );

        breaker.recordSuccess();
        const totalDurationMs = Math.max(0, this.clock() - executionStartedAt);

        this.emit({
          type: 'execution:complete',
          timestamp: this.clock(),
          providerId: provider.id,
          fallbackUsed,
          totalDurationMs,
          attemptCount: providerAttempts,
        });

        return {
          providerId: provider.id,
          output: value,
          fallbackUsed,
          totalDurationMs,
          attempts,
        };
      } catch (error) {
        const classification = classifyError(error);

        if (classification.tripsCircuit) {
          breaker.recordFailure();
        } else {
          breaker.releaseWithoutTrip();
        }

        if (classification.category === 'aborted') {
          this.emit({
            type: 'execution:failed',
            timestamp: this.clock(),
            totalDurationMs: Math.max(0, this.clock() - executionStartedAt),
            attemptCount: attempts.length,
            error,
          });
          throw error;
        }

        if (classification.category === 'client_error' && !this.fallbackOnClientError) {
          const allFailed = new AllProvidersFailedError(attempts);
          this.emit({
            type: 'execution:failed',
            timestamp: this.clock(),
            totalDurationMs: Math.max(0, this.clock() - executionStartedAt),
            attemptCount: attempts.length,
            error: allFailed,
          });
          throw allFailed;
        }

        if (nextProvider) {
          this.emit({
            type: 'fallback:switch',
            timestamp: this.clock(),
            fromProviderId: provider.id,
            toProviderId: nextProvider.id,
            reason: classification.category,
          });
        }
      }
    }

    const totalDurationMs = Math.max(0, this.clock() - executionStartedAt);
    const allFailed = new AllProvidersFailedError(attempts);

    this.emit({
      type: 'execution:failed',
      timestamp: this.clock(),
      totalDurationMs,
      attemptCount: attempts.length,
      error: allFailed,
    });

    throw allFailed;
  }

  getHealth(): Record<string, CircuitSnapshot> {
    const health: Record<string, CircuitSnapshot> = {};
    for (const [providerId, breaker] of this.breakers.entries()) {
      health[providerId] = breaker.getSnapshot();
    }
    return health;
  }

  resetCircuits(): void {
    for (const breaker of this.breakers.values()) {
      breaker.reset();
    }
  }
}
