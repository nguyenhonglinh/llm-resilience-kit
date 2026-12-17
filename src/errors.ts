import type { AttemptRecord, ErrorClassification } from './types.js';

const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/**
 * Base error class for all errors produced by llm-resilience-kit.
 */
export class LLMResilienceError extends Error {
  readonly code: string;

  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LLMResilienceError';
    this.code = code;
  }
}

/**
 * Thrown when an individual provider attempt exceeds its configured timeout budget.
 */
export class TimeoutError extends LLMResilienceError {
  readonly timeoutMs: number;
  readonly providerId?: string;

  constructor(timeoutMs: number, providerId?: string, options?: ErrorOptions) {
    const scope = providerId ? ` for provider "${providerId}"` : '';
    super(`Operation timed out after ${timeoutMs}ms${scope}`, 'ERR_TIMEOUT', options);
    this.name = 'TimeoutError';
    this.timeoutMs = timeoutMs;
    if (providerId !== undefined) {
      this.providerId = providerId;
    }
  }
}

/**
 * Thrown when a provider's circuit breaker is open and rejects execution.
 */
export class CircuitOpenError extends LLMResilienceError {
  readonly providerId: string;
  readonly nextAttemptAt: number;

  constructor(providerId: string, nextAttemptAt: number) {
    super(`Circuit breaker is open for provider "${providerId}"`, 'ERR_CIRCUIT_OPEN');
    this.name = 'CircuitOpenError';
    this.providerId = providerId;
    this.nextAttemptAt = nextAttemptAt;
  }
}

/**
 * Thrown when LLM output cannot be parsed as JSON or fails schema validation.
 */
export class SchemaValidationError extends LLMResilienceError {
  readonly issues: string[];
  readonly rawOutput: string;

  constructor(message: string, issues: string[], rawOutput: string, options?: ErrorOptions) {
    super(message, 'ERR_SCHEMA_VALIDATION', options);
    this.name = 'SchemaValidationError';
    this.issues = issues;
    this.rawOutput = rawOutput;
  }
}

/**
 * Thrown when every configured provider fails or is skipped by an open circuit.
 */
export class AllProvidersFailedError extends LLMResilienceError {
  readonly attempts: AttemptRecord[];

  constructor(attempts: AttemptRecord[], message?: string) {
    const summary =
      message ??
      `All ${attempts.length} provider attempt(s) failed (${attempts
        .map((a) => `${a.providerId}#${a.attempt}:${a.classification?.category ?? 'unknown'}`)
        .join(', ')})`;
    const lastError = attempts.at(-1)?.error;
    super(summary, 'ERR_ALL_PROVIDERS_FAILED', lastError !== undefined ? { cause: lastError } : undefined);
    this.name = 'AllProvidersFailedError';
    this.attempts = attempts;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function extractStatusCode(error: unknown): number | undefined {
  if (!isRecord(error)) {
    return undefined;
  }
  const direct = error['status'] ?? error['statusCode'];
  if (typeof direct === 'number' && Number.isFinite(direct)) {
    return direct;
  }
  const response = error['response'];
  if (isRecord(response)) {
    const nested = response['status'] ?? response['statusCode'];
    if (typeof nested === 'number' && Number.isFinite(nested)) {
      return nested;
    }
  }
  return undefined;
}

function readHeaderCaseInsensitive(headers: unknown, name: string): string | undefined {
  if (!headers) {
    return undefined;
  }
  const target = name.toLowerCase();

  // Supports Fetch API Headers or Map-like containers with .get()
  if (isRecord(headers) && typeof headers['get'] === 'function') {
    const getter = headers['get'] as (key: string) => unknown;
    const value = getter.call(headers, name) ?? getter.call(headers, target);
    return typeof value === 'string' ? value : undefined;
  }

  if (isRecord(headers)) {
    for (const [key, val] of Object.entries(headers)) {
      if (key.toLowerCase() === target) {
        if (typeof val === 'string') {
          return val;
        }
        if (Array.isArray(val) && typeof val[0] === 'string') {
          return val[0];
        }
        if (typeof val === 'number' && Number.isFinite(val)) {
          return String(val);
        }
      }
    }
  }
  return undefined;
}

function parseRetryAfterMs(headerValue: string | undefined, nowMs = Date.now()): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const numericSeconds = Number(trimmed);
  if (Number.isFinite(numericSeconds) && numericSeconds >= 0) {
    return Math.round(numericSeconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - nowMs);
  }
  return undefined;
}

function extractRetryAfterMs(error: unknown): number | undefined {
  if (!isRecord(error)) {
    return undefined;
  }
  const direct = readHeaderCaseInsensitive(error['headers'], 'retry-after');
  if (direct !== undefined) {
    return parseRetryAfterMs(direct);
  }
  const response = error['response'];
  if (isRecord(response)) {
    const nested = readHeaderCaseInsensitive(response['headers'], 'retry-after');
    if (nested !== undefined) {
      return parseRetryAfterMs(nested);
    }
  }
  return undefined;
}

function extractErrorCode(error: unknown): string | undefined {
  if (!isRecord(error)) {
    return undefined;
  }
  if (typeof error['code'] === 'string') {
    return error['code'];
  }
  if (isRecord(error['cause']) && typeof error['cause']['code'] === 'string') {
    return error['cause']['code'];
  }
  return undefined;
}

/**
 * Classifies arbitrary errors thrown by LLM SDKs, fetch clients, or validators
 * into retryability and circuit-breaker policies.
 */
export function classifyError(error: unknown): ErrorClassification {
  if (error instanceof TimeoutError) {
    return {
      category: 'timeout',
      retryable: true,
      tripsCircuit: true,
    };
  }

  if (error instanceof CircuitOpenError) {
    return {
      category: 'circuit_open',
      retryable: false,
      tripsCircuit: false,
    };
  }

  if (error instanceof SchemaValidationError) {
    return {
      category: 'schema_validation',
      retryable: true,
      tripsCircuit: false,
    };
  }

  if (isRecord(error) && error['name'] === 'AbortError') {
    return {
      category: 'aborted',
      retryable: false,
      tripsCircuit: false,
    };
  }

  const statusCode = extractStatusCode(error);
  const retryAfterMs = extractRetryAfterMs(error);

  if (statusCode !== undefined) {
    if (statusCode === 429) {
      return {
        category: 'rate_limit',
        retryable: true,
        tripsCircuit: true,
        statusCode,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      };
    }

    if (statusCode === 408) {
      return {
        category: 'timeout',
        retryable: true,
        tripsCircuit: true,
        statusCode,
      };
    }

    if (statusCode >= 500 && statusCode <= 599) {
      return {
        category: 'server_error',
        retryable: true,
        tripsCircuit: true,
        statusCode,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      };
    }

    if (statusCode >= 400 && statusCode <= 499) {
      return {
        category: 'client_error',
        retryable: false,
        tripsCircuit: false,
        statusCode,
      };
    }
  }

  const code = extractErrorCode(error);
  if (code && RETRYABLE_NETWORK_CODES.has(code)) {
    return {
      category: 'network',
      retryable: true,
      tripsCircuit: true,
    };
  }

  if (error instanceof TypeError && /fetch failed|network/i.test(error.message)) {
    return {
      category: 'network',
      retryable: true,
      tripsCircuit: true,
    };
  }

  return {
    category: 'unknown',
    retryable: false,
    tripsCircuit: true,
  };
}
