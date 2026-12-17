export type ErrorCategory =
  | 'timeout'
  | 'aborted'
  | 'rate_limit'
  | 'server_error'
  | 'client_error'
  | 'network'
  | 'schema_validation'
  | 'circuit_open'
  | 'unknown';

export interface ErrorClassification {
  category: ErrorCategory;
  retryable: boolean;
  tripsCircuit: boolean;
  statusCode?: number;
  retryAfterMs?: number;
}

export type JitterStrategy = 'none' | 'full' | 'equal';

export interface RetryPolicy {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitter?: JitterStrategy;
  respectRetryAfter?: boolean;
}

export type CircuitState = 'closed' | 'open' | 'half_open';

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  resetTimeoutMs?: number;
  halfOpenMaxRequests?: number;
  successThreshold?: number;
  clock?: () => number;
  onStateChange?: (from: CircuitState, to: CircuitState) => void;
}

export interface CircuitSnapshot {
  state: CircuitState;
  failureCount: number;
  halfOpenInFlight: number;
  halfOpenSuccesses: number;
  openedAt: number | null;
  nextAttemptAt: number | null;
}

export interface ExecutionContext {
  providerId: string;
  attempt: number;
  signal: AbortSignal;
}

export interface AttemptRecord {
  providerId: string;
  attempt: number;
  durationMs: number;
  success: boolean;
  skipped?: boolean;
  error?: unknown;
  classification?: ErrorClassification;
}

export interface ProviderTarget<TInput, TOutput> {
  id: string;
  invoke: (input: TInput, context: ExecutionContext) => Promise<TOutput>;
  timeoutMs?: number;
  retry?: RetryPolicy;
  circuitBreaker?: Omit<CircuitBreakerOptions, 'clock' | 'onStateChange'>;
}

export interface ExecutionResult<TOutput> {
  providerId: string;
  output: TOutput;
  fallbackUsed: boolean;
  totalDurationMs: number;
  attempts: AttemptRecord[];
}

export interface ExecuteOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type TelemetryEvent =
  | {
      type: 'attempt:start';
      timestamp: number;
      providerId: string;
      attempt: number;
    }
  | {
      type: 'attempt:success';
      timestamp: number;
      providerId: string;
      attempt: number;
      durationMs: number;
    }
  | {
      type: 'attempt:retry';
      timestamp: number;
      providerId: string;
      attempt: number;
      delayMs: number;
      category: ErrorCategory;
      error: unknown;
    }
  | {
      type: 'attempt:error';
      timestamp: number;
      providerId: string;
      attempt: number;
      durationMs: number;
      category: ErrorCategory;
      retryable: boolean;
      error: unknown;
    }
  | {
      type: 'fallback:switch';
      timestamp: number;
      fromProviderId: string;
      toProviderId: string;
      reason: ErrorCategory;
    }
  | {
      type: 'circuit:state_change';
      timestamp: number;
      providerId: string;
      from: CircuitState;
      to: CircuitState;
    }
  | {
      type: 'execution:complete';
      timestamp: number;
      providerId: string;
      fallbackUsed: boolean;
      totalDurationMs: number;
      attemptCount: number;
    }
  | {
      type: 'execution:failed';
      timestamp: number;
      totalDurationMs: number;
      attemptCount: number;
      error: unknown;
    };

export type TelemetryHandler = (event: TelemetryEvent) => void;

export interface RouterOptions<TInput, TOutput> {
  providers: readonly ProviderTarget<TInput, TOutput>[];
  defaultTimeoutMs?: number;
  defaultRetry?: RetryPolicy;
  defaultCircuitBreaker?: Omit<CircuitBreakerOptions, 'clock' | 'onStateChange'>;
  fallbackOnClientError?: boolean;
  onEvent?: TelemetryHandler;
  clock?: () => number;
  random?: () => number;
}

export interface LatencyPercentiles {
  p50: number;
  p95: number;
  p99: number;
  min: number;
  max: number;
  avg: number;
}

export interface ProviderMetrics {
  providerId: string;
  requests: number;
  successes: number;
  failures: number;
  retries: number;
  circuitSkips: number;
  successRate: number;
  latency: LatencyPercentiles;
}
