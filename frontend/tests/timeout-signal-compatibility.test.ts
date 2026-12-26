import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLinkedTimeoutSignal } from '../api/_lib/providers/errors.js';

describe('ARC Provider Timeout Signal Compatibility (Node 22 & Node 24)', () => {
  it('fires TimeoutError without any other active event-loop handles', async () => {
    const linked = createLinkedTimeoutSignal(40);
    try {
      const reason = await new Promise<unknown>((resolve) => {
        linked.signal.addEventListener('abort', () => resolve(linked.signal.reason), { once: true });
      });
      assert.equal(linked.timeoutSignal.aborted, true);
      assert.equal(linked.signal.aborted, true);
      assert.ok(reason instanceof Error);
      assert.equal(reason.name, 'TimeoutError');
    } finally {
      linked.cleanup();
    }
  });

  it('preserves caller-abort reason and precedence and does not trigger timeout afterwards', async () => {
    const caller = new AbortController();
    const customReason = new Error('User pressed Stop');
    const linked = createLinkedTimeoutSignal(200, caller.signal);
    try {
      const abortPromise = new Promise<unknown>((resolve) => {
        linked.signal.addEventListener('abort', () => resolve(linked.signal.reason), { once: true });
      });
      caller.abort(customReason);
      const reason = await abortPromise;
      assert.equal(reason, customReason);
      assert.equal(linked.signal.aborted, true);
      assert.equal(linked.timeoutSignal.aborted, false);
    } finally {
      linked.cleanup();
      linked.cleanup(); // idempotent
    }
  });

  it('handles pre-aborted caller signals without arming a deadline timeout', () => {
    const caller = new AbortController();
    const preReason = new Error('Already cancelled before dispatch');
    caller.abort(preReason);
    const linked = createLinkedTimeoutSignal(50, caller.signal);
    try {
      assert.equal(linked.signal.aborted, true);
      assert.equal(linked.signal.reason, preReason);
      assert.equal(linked.timeoutSignal.aborted, false);
    } finally {
      linked.cleanup();
    }
  });

  it('clears the deadline timer cleanly when cleanup() runs before expiry', async () => {
    const linked = createLinkedTimeoutSignal(40);
    linked.cleanup();
    linked.cleanup(); // idempotent
    await new Promise((resolve) => setTimeout(resolve, 75));
    assert.equal(linked.signal.aborted, false);
    assert.equal(linked.timeoutSignal.aborted, false);
  });

  it('supports zero-millisecond deadlines by aborting promptly with TimeoutError', async () => {
    const linked = createLinkedTimeoutSignal(0);
    try {
      const reason = await new Promise<unknown>((resolve) => {
        linked.signal.addEventListener('abort', () => resolve(linked.signal.reason), { once: true });
      });
      assert.equal(linked.timeoutSignal.aborted, true);
      assert.ok(reason instanceof Error);
      assert.equal(reason.name, 'TimeoutError');
    } finally {
      linked.cleanup();
    }
  });
});
