import { describe, expect, it } from 'vitest';
import {
  CircuitOpenError,
  SchemaValidationError,
  TimeoutError,
  classifyError,
} from '../src/index.js';

describe('classifyError', () => {
  it('classifies TimeoutError as retryable and circuit-tripping', () => {
    const result = classifyError(new TimeoutError(500, 'openai'));
    expect(result).toEqual({
      category: 'timeout',
      retryable: true,
      tripsCircuit: true,
    });
  });

  it('classifies AbortError as non-retryable and non-tripping', () => {
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const result = classifyError(abortErr);
    expect(result).toEqual({
      category: 'aborted',
      retryable: false,
      tripsCircuit: false,
    });
  });

  it('classifies SchemaValidationError as retryable without tripping the circuit', () => {
    const err = new SchemaValidationError('bad schema', ['missing field'], 'raw');
    const result = classifyError(err);
    expect(result).toEqual({
      category: 'schema_validation',
      retryable: true,
      tripsCircuit: false,
    });
  });

  it('classifies CircuitOpenError as non-retryable', () => {
    const result = classifyError(new CircuitOpenError('openai', Date.now() + 1000));
    expect(result).toEqual({
      category: 'circuit_open',
      retryable: false,
      tripsCircuit: false,
    });
  });

  it('extracts 429 status and Retry-After header from plain objects and Headers', () => {
    const fromPlain = classifyError({
      status: 429,
      headers: { 'Retry-After': '3' },
    });
    expect(fromPlain).toEqual({
      category: 'rate_limit',
      retryable: true,
      tripsCircuit: true,
      statusCode: 429,
      retryAfterMs: 3000,
    });

    const fromResponseHeaders = classifyError({
      response: {
        status: 429,
        headers: new Headers({ 'retry-after': '1.5' }),
      },
    });
    expect(fromResponseHeaders.retryAfterMs).toBe(1500);
    expect(fromResponseHeaders.category).toBe('rate_limit');
  });

  it('classifies 5xx as server_error and 4xx (except 408/429) as client_error', () => {
    expect(classifyError({ statusCode: 503 })).toEqual({
      category: 'server_error',
      retryable: true,
      tripsCircuit: true,
      statusCode: 503,
    });

    expect(classifyError({ status: 408 })).toEqual({
      category: 'timeout',
      retryable: true,
      tripsCircuit: true,
      statusCode: 408,
    });

    expect(classifyError({ status: 400 })).toEqual({
      category: 'client_error',
      retryable: false,
      tripsCircuit: false,
      statusCode: 400,
    });
  });

  it('classifies transient network error codes and fetch TypeError as network', () => {
    expect(classifyError({ code: 'ECONNRESET' })).toEqual({
      category: 'network',
      retryable: true,
      tripsCircuit: true,
    });

    expect(classifyError({ cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } })).toEqual({
      category: 'network',
      retryable: true,
      tripsCircuit: true,
    });

    expect(classifyError(new TypeError('fetch failed'))).toEqual({
      category: 'network',
      retryable: true,
      tripsCircuit: true,
    });
  });

  it('classifies unknown errors as non-retryable', () => {
    expect(classifyError(new Error('unexpected'))).toEqual({
      category: 'unknown',
      retryable: false,
      tripsCircuit: true,
    });
  });
});
