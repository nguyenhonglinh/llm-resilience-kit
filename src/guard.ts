import { SchemaValidationError } from './errors.js';

export interface SafeParseResult<T> {
  success: true;
  data: T;
}

export interface SafeParseFailure {
  success: false;
  error: {
    issues?: Array<{ path?: PropertyKey[]; message: string }>;
    message?: string;
  };
}

export type SafeParseValidator<T> = {
  safeParse: (input: unknown) => SafeParseResult<T> | SafeParseFailure;
};

export type FunctionalValidator<T> = (input: unknown) => T;

export type Validator<T> = SafeParseValidator<T> | FunctionalValidator<T>;

function findBalancedJsonSpan(text: string): string | null {
  let startIndex = -1;
  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      if (startIndex !== -1) {
        inString = true;
      }
      continue;
    }

    if (ch === '{' || ch === '[') {
      if (startIndex === -1) {
        startIndex = i;
      }
      stack.push(ch === '{' ? '}' : ']');
      continue;
    }

    if (ch === '}' || ch === ']') {
      if (stack.length === 0) {
        continue;
      }
      const expected = stack.pop();
      if (expected !== ch) {
        // Mismatched bracket; reset scan after the initial start
        startIndex = -1;
        stack.length = 0;
        continue;
      }
      if (stack.length === 0 && startIndex !== -1) {
        return text.slice(startIndex, i + 1);
      }
    }
  }

  return null;
}

/**
 * Extracts raw JSON from plain JSON text, markdown code fences, or prose-wrapped responses.
 */
export function extractJson(rawText: string): string {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    throw new SchemaValidationError('Model output is empty', ['Empty output'], rawText);
  }

  // Try fenced markdown blocks first (```json ... ``` or ``` ... ```)
  const fenceRegex = /```(?:json)?\s*\r?\n([\s\S]*?)```/gi;
  for (const match of trimmed.matchAll(fenceRegex)) {
    const candidate = match[1]?.trim();
    if (candidate) {
      const span = findBalancedJsonSpan(candidate);
      if (span) {
        return span;
      }
    }
  }

  const span = findBalancedJsonSpan(trimmed);
  if (span) {
    return span;
  }

  throw new SchemaValidationError('No JSON object or array found in model output', ['Missing JSON payload'], rawText);
}

/**
 * Extracts JSON from raw LLM text, parses it, and validates it against a Zod-compatible
 * safeParse schema or a custom validator function.
 */
export function parseStructuredOutput<T>(rawText: string, validator: Validator<T>): T {
  const jsonText = extractJson(rawText);

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid JSON syntax';
    throw new SchemaValidationError(`Failed to parse JSON: ${message}`, [message], rawText, {
      cause: error,
    });
  }

  if (typeof validator === 'function') {
    try {
      return validator(parsed);
    } catch (error) {
      if (error instanceof SchemaValidationError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : 'Custom validation failed';
      throw new SchemaValidationError(`Schema validation failed: ${message}`, [message], rawText, {
        cause: error,
      });
    }
  }

  const result = validator.safeParse(parsed);
  if (result.success) {
    return result.data;
  }

  const issues =
    result.error.issues?.map((issue) => {
      const path = issue.path && issue.path.length > 0 ? `${issue.path.map(String).join('.')}: ` : '';
      return `${path}${issue.message}`;
    }) ?? [result.error.message ?? 'Schema validation failed'];

  throw new SchemaValidationError(`Schema validation failed: ${issues.join('; ')}`, issues, rawText);
}
