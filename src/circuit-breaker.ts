import type { CircuitBreakerOptions, CircuitSnapshot, CircuitState } from './types.js';

/**
 * Three-state circuit breaker (closed -> open -> half_open) tailored for upstream LLM providers.
 */
export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly halfOpenMaxRequests: number;
  private readonly successThreshold: number;
  private readonly clock: () => number;
  private readonly onStateChange?: (from: CircuitState, to: CircuitState) => void;

  private state: CircuitState = 'closed';
  private failureCount = 0;
  private halfOpenInFlight = 0;
  private halfOpenSuccesses = 0;
  private openedAt: number | null = null;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 5;
    this.resetTimeoutMs = options.resetTimeoutMs ?? 30_000;
    this.halfOpenMaxRequests = options.halfOpenMaxRequests ?? 1;
    this.successThreshold = options.successThreshold ?? 2;
    this.clock = options.clock ?? (() => Date.now());
    if (options.onStateChange !== undefined) {
      this.onStateChange = options.onStateChange;
    }

    if (this.failureThreshold < 1) {
      throw new RangeError('failureThreshold must be >= 1');
    }
    if (this.resetTimeoutMs < 0) {
      throw new RangeError('resetTimeoutMs must be >= 0');
    }
    if (this.halfOpenMaxRequests < 1) {
      throw new RangeError('halfOpenMaxRequests must be >= 1');
    }
    if (this.successThreshold < 1) {
      throw new RangeError('successThreshold must be >= 1');
    }
  }

  private transition(next: CircuitState): void {
    if (this.state === next) {
      return;
    }
    const prev = this.state;
    this.state = next;
    this.onStateChange?.(prev, next);
  }

  private evaluateOpenTimeout(): void {
    if (this.state === 'open' && this.openedAt !== null) {
      if (this.clock() - this.openedAt >= this.resetTimeoutMs) {
        this.halfOpenInFlight = 0;
        this.halfOpenSuccesses = 0;
        this.transition('half_open');
      }
    }
  }

  /**
   * Checks whether a request can execute right now without mutating probe counters.
   */
  canExecute(): boolean {
    this.evaluateOpenTimeout();
    if (this.state === 'closed') {
      return true;
    }
    if (this.state === 'open') {
      return false;
    }
    return this.halfOpenInFlight < this.halfOpenMaxRequests;
  }

  /**
   * Attempts to acquire an execution slot, incrementing the half-open probe count when applicable.
   */
  tryAcquire(): boolean {
    this.evaluateOpenTimeout();

    if (this.state === 'closed') {
      return true;
    }

    if (this.state === 'open') {
      return false;
    }

    if (this.halfOpenInFlight >= this.halfOpenMaxRequests) {
      return false;
    }

    this.halfOpenInFlight += 1;
    return true;
  }

  /**
   * Records a successful execution and closes a half-open circuit once successThreshold is reached.
   */
  recordSuccess(): void {
    if (this.state === 'closed') {
      this.failureCount = 0;
      return;
    }

    if (this.state === 'half_open') {
      this.halfOpenInFlight = Math.max(0, this.halfOpenInFlight - 1);
      this.halfOpenSuccesses += 1;

      if (this.halfOpenSuccesses >= this.successThreshold) {
        this.failureCount = 0;
        this.halfOpenInFlight = 0;
        this.halfOpenSuccesses = 0;
        this.openedAt = null;
        this.transition('closed');
      }
    }
  }

  /**
   * Records an upstream failure and trips the circuit when thresholds are exceeded.
   */
  recordFailure(): void {
    if (this.state === 'half_open') {
      this.halfOpenInFlight = Math.max(0, this.halfOpenInFlight - 1);
      this.halfOpenSuccesses = 0;
      this.openedAt = this.clock();
      this.transition('open');
      return;
    }

    if (this.state === 'open') {
      return;
    }

    this.failureCount += 1;
    if (this.failureCount >= this.failureThreshold) {
      this.openedAt = this.clock();
      this.transition('open');
    }
  }

  /**
   * Releases an acquired half-open slot when an attempt failed due to caller input or cancellation
   * rather than upstream provider health.
   */
  releaseWithoutTrip(): void {
    if (this.state === 'half_open') {
      this.halfOpenInFlight = Math.max(0, this.halfOpenInFlight - 1);
    }
  }

  getState(): CircuitState {
    this.evaluateOpenTimeout();
    return this.state;
  }

  getSnapshot(): CircuitSnapshot {
    this.evaluateOpenTimeout();
    return {
      state: this.state,
      failureCount: this.failureCount,
      halfOpenInFlight: this.halfOpenInFlight,
      halfOpenSuccesses: this.halfOpenSuccesses,
      openedAt: this.openedAt,
      nextAttemptAt: this.state === 'open' && this.openedAt !== null ? this.openedAt + this.resetTimeoutMs : null,
    };
  }

  reset(): void {
    this.failureCount = 0;
    this.halfOpenInFlight = 0;
    this.halfOpenSuccesses = 0;
    this.openedAt = null;
    this.transition('closed');
  }
}
