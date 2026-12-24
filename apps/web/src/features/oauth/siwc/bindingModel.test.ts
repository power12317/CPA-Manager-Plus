import { describe, expect, it, vi } from 'vitest';
import { createSiwcStart, siwcCallbackError } from './bindingModel';

describe('temporary SIWC callback and lifecycle', () => {
  const url = 'http://127.0.0.1:1455/auth/callback?code=a%2Bb&state=session&client_id=issued';
  const initial =
    'https://auth.openai.com/api/accounts/authorize?state=session&client_id=dynamic_agent_client';
  const reauth = initial.replace('dynamic_agent_client', 'issued');
  const omitted =
    url.replace('&client_id=issued', '') +
    '&scope=openid+offline_access&iss=https%3A%2F%2Fauth.openai.com';
  it('requires the exact redirect, matching state and issued client_id without rewriting the URL', () => {
    expect(siwcCallbackError(url, 'session', initial)).toBeNull();
    for (const invalid of [
      url + '&state=session',
      url + '&code=other',
      url + '&client_id=issued',
      url + '&error=denied',
      url + '#fragment',
      url.replace('127.0.0.1', 'localhost'),
      url.replace('/auth/callback', '/other'),
      url.replace('http:', 'https:'),
    ])
      expect(siwcCallbackError(invalid, 'session', initial)).toBe('siwc.invalid_callback');
    expect(
      siwcCallbackError(
        'http://127.0.0.1:1455/auth/callback?state=session&error=access_denied',
        'session',
        initial
      )
    ).toBeNull();
  });

  it('only accepts an omitted client ID for a matching saved registration', () => {
    expect(siwcCallbackError(omitted, 'session', reauth)).toBeNull();
    expect(siwcCallbackError(omitted + '&client_id=', 'session', reauth)).toBeNull();
    expect(siwcCallbackError(url, 'session', reauth)).toBeNull();
    expect(siwcCallbackError(url.replace('issued', 'other'), 'session', reauth)).toBe(
      'siwc.client_mismatch'
    );
    expect(siwcCallbackError(omitted, 'session', initial)).toBe('siwc.missing_client_id');
    expect(
      siwcCallbackError(omitted, 'session', 'https://auth.openai.com/authorize?state=session')
    ).toBe('siwc.missing_client_id');
    expect(siwcCallbackError(omitted + '&client_id=dynamic_agent_client', 'session', initial)).toBe(
      'siwc.missing_client_id'
    );
    expect(siwcCallbackError(omitted, 'other', reauth)).toBe('siwc.state_mismatch');
    expect(siwcCallbackError(omitted, 'session', reauth.replace('session', 'old'))).toBe(
      'siwc.state_mismatch'
    );
    expect(siwcCallbackError(omitted, 'session', reauth + '&client_id=issued')).toBe(
      'siwc.state_mismatch'
    );
  });

  it('cancels a late start on its captured connection and never delivers it to a closed dialog', async () => {
    let resolve!: (result: { state: string }) => void;
    const cancel = vi.fn().mockResolvedValue(undefined);
    const onResult = vi.fn();
    const onError = vi.fn();
    const attempt = createSiwcStart({
      start: () =>
        new Promise<{ state: string }>((done) => {
          resolve = done;
        }),
      cancel,
      onResult,
      onError,
    });
    const pending = attempt.start();
    attempt.close();
    resolve({ state: 'old-cpa-session' });
    await pending;
    attempt.close();
    expect(cancel).toHaveBeenCalledExactlyOnceWith('old-cpa-session');
    expect(onResult).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('does not cancel a completed session or start twice', async () => {
    const start = vi.fn().mockResolvedValue({ state: 'done' });
    const cancel = vi.fn();
    const attempt = createSiwcStart({ start, cancel, onResult: vi.fn(), onError: vi.fn() });
    await attempt.start();
    await attempt.start();
    attempt.complete();
    attempt.close();
    expect(start).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
  });
});
