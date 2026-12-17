import { describe, expect, it } from 'vitest';
import {
  SchemaValidationError,
  extractJson,
  parseStructuredOutput,
  type SafeParseValidator,
} from '../src/index.js';

interface TaskOutput {
  title: string;
  priority: number;
}

const taskValidator: SafeParseValidator<TaskOutput> = {
  safeParse(input: unknown) {
    if (typeof input !== 'object' || input === null) {
      return { success: false, error: { message: 'Expected object' } };
    }
    const obj = input as Record<string, unknown>;
    const issues: Array<{ path?: PropertyKey[]; message: string }> = [];
    if (typeof obj['title'] !== 'string') {
      issues.push({ path: ['title'], message: 'Expected string' });
    }
    if (typeof obj['priority'] !== 'number') {
      issues.push({ path: ['priority'], message: 'Expected number' });
    }
    if (issues.length > 0) {
      return { success: false, error: { issues } };
    }
    return {
      success: true,
      data: { title: obj['title'] as string, priority: obj['priority'] as number },
    };
  },
};

describe('extractJson & parseStructuredOutput', () => {
  it('parses fenced markdown JSON blocks', () => {
    const raw = `Here is the structured payload:\n\`\`\`json\n{"title": "Ship v1", "priority": 1}\n\`\`\`\nLet me know if you need changes.`;
    expect(extractJson(raw)).toBe('{"title": "Ship v1", "priority": 1}');
    expect(parseStructuredOutput(raw, taskValidator)).toEqual({ title: 'Ship v1', priority: 1 });
  });

  it('extracts JSON wrapped in prose while ignoring braces inside string literals', () => {
    const raw = 'Result: {"title": "Use {braces} safely", "priority": 2} end.';
    expect(parseStructuredOutput(raw, taskValidator)).toEqual({
      title: 'Use {braces} safely',
      priority: 2,
    });
  });

  it('supports functional validators', () => {
    const raw = '[1, 2, 3]';
    const parsed = parseStructuredOutput(raw, (input) => {
      if (!Array.isArray(input)) {
        throw new Error('Expected array');
      }
      return input as number[];
    });
    expect(parsed).toEqual([1, 2, 3]);
  });

  it('throws SchemaValidationError with path issues on invalid schema', () => {
    const raw = '{"title": 123}';
    expect(() => parseStructuredOutput(raw, taskValidator)).toThrowError(SchemaValidationError);

    try {
      parseStructuredOutput(raw, taskValidator);
    } catch (err) {
      expect(err).toBeInstanceOf(SchemaValidationError);
      const schemaErr = err as SchemaValidationError;
      expect(schemaErr.issues).toEqual(['title: Expected string', 'priority: Expected number']);
    }
  });

  it('throws SchemaValidationError on malformed JSON', () => {
    expect(() => parseStructuredOutput('{"title": broken}', taskValidator)).toThrowError(
      SchemaValidationError,
    );
  });
});
