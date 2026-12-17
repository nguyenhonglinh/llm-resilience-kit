import { describe, expect, it } from 'vitest';
import { TimeoutError, withTimeout } from '../src/index.js';

describe('withTimeout', () => {
  it('resolves when operation finishes within budget', async () => {
    const value = await withTimeout(async () => 'done', 50);
    expect(value).toBe('done');
  });

  it('throws TimeoutError and aborts inner signal when budget expires', async () => {
    let innerAborted = false;

    await expect(
      withTimeout(
        (signal) =>
          new Promise<string>((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              innerAborted = true;
              reject(signal.reason);
            });
          }),
        15,
        undefined,
        'openai',
      ),
    ).rejects.toBeInstanceOf(TimeoutError);

    expect(innerAborted).toBe(true);
  });

  it('propagates parent AbortSignal immediately without wrapping as TimeoutError', async () => {
    const parent = new AbortController();
    const customReason = Object.assign(new Error('user aborted'), { name: 'AbortError' });

    setTimeout(() => parent.abort(customReason), 10);

    await expect(
      withTimeout(
        (signal) =>
          new Promise<string>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
          }),
        200,
        parent.signal,
      ),
    ).rejects.toBe(customReason);
  });

  it('rejects immediately if parent signal is already aborted', async () => {
    const parent = new AbortController();
    parent.abort(Object.assign(new Error('pre-aborted'), { name: 'AbortError' }));

    await expect(withTimeout(async () => 'never', 50, parent.signal)).rejects.toThrow('pre-aborted');
  });
});
