import {
  MetricsCollector,
  ResilientLLMRouter,
  parseStructuredOutput,
  type SafeParseValidator,
} from '../src/index.js';

interface SentimentResponse {
  sentiment: 'positive' | 'neutral' | 'negative';
  confidence: number;
}

const sentimentValidator: SafeParseValidator<SentimentResponse> = {
  safeParse(input: unknown) {
    if (typeof input !== 'object' || input === null) {
      return { success: false, error: { message: 'Expected JSON object' } };
    }
    const obj = input as Record<string, unknown>;
    if (
      (obj['sentiment'] === 'positive' ||
        obj['sentiment'] === 'neutral' ||
        obj['sentiment'] === 'negative') &&
      typeof obj['confidence'] === 'number'
    ) {
      return {
        success: true,
        data: {
          sentiment: obj['sentiment'],
          confidence: obj['confidence'],
        },
      };
    }
    return {
      success: false,
      error: {
        issues: [{ path: ['sentiment'], message: 'Invalid sentiment payload' }],
      },
    };
  },
};

async function main(): Promise<void> {
  const metrics = new MetricsCollector();

  const router = new ResilientLLMRouter<string, SentimentResponse>({
    defaultTimeoutMs: 2_000,
    defaultRetry: { maxAttempts: 2, baseDelayMs: 20, maxDelayMs: 100, jitter: 'equal' },
    defaultCircuitBreaker: { failureThreshold: 2, resetTimeoutMs: 5_000 },
    onEvent: metrics.listener,
    providers: [
      {
        id: 'openai:gpt-4o-mini',
        async invoke() {
          const rateLimited = Object.assign(new Error('Rate limit exceeded'), {
            status: 429,
            headers: { 'retry-after': '0' },
          });
          throw rateLimited;
        },
      },
      {
        id: 'anthropic:claude-sonnet',
        async invoke(prompt) {
          const rawModelText = `\`\`\`json\n{"sentiment": "positive", "confidence": 0.96, "echo": ${JSON.stringify(
            prompt.slice(0, 24),
          )}}\n\`\`\``;
          return parseStructuredOutput(rawModelText, sentimentValidator);
        },
      },
    ],
  });

  const result = await router.execute('Customer praised the low latency and clean failover.');
  console.log('Execution result:', {
    providerId: result.providerId,
    fallbackUsed: result.fallbackUsed,
    output: result.output,
    attemptCount: result.attempts.length,
  });
  console.log('Telemetry snapshot:', JSON.stringify(metrics.getSnapshot(), null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
