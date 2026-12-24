// Temporary binding lifecycle; remove when direct upstream provides SIWC.
export function siwcCallbackError(value: string, state: string, authorizationUrl: string) {
  try {
    const raw = value.trim();
    const url = new URL(raw);
    const params = url.searchParams;
    const get = (key: string) => params.get(key)?.trim();
    if (
      raw.split('?')[0] !== 'http://127.0.0.1:1455/auth/callback' ||
      raw.includes('#') ||
      ['state', 'code', 'client_id', 'error'].some((key) => params.getAll(key).length > 1) ||
      Boolean(get('code')) === Boolean(get('error'))
    )
      return 'siwc.invalid_callback';
    if (!state || get('state') !== state) return 'siwc.state_mismatch';
    if (get('error')) return null;

    // CPA reuses an issued registration for reauthorization. Only that pending
    // session can accept an omitted client_id. Never synthesize callback fields.
    const start = new URL(authorizationUrl).searchParams;
    const registration = start.get('client_id')?.trim();
    const issued = get('client_id');
    if (
      start.getAll('client_id').length > 1 ||
      start.getAll('state').length > 1 ||
      (start.has('state') && start.get('state') !== state)
    )
      return 'siwc.state_mismatch';
    if (registration && registration !== 'dynamic_agent_client' && start.get('state') === state) {
      return issued && issued !== registration ? 'siwc.client_mismatch' : null;
    }
    return !issued || issued === 'dynamic_agent_client' ? 'siwc.missing_client_id' : null;
  } catch {
    return 'siwc.invalid_callback';
  }
}

// Do not abort start: its late response is needed to cancel the captured session.
export function createSiwcStart<T extends { state: string }>(options: {
  start: () => Promise<T>;
  cancel: (state: string) => Promise<unknown>;
  onResult: (result: T) => void;
  onError: (error: unknown) => void;
}) {
  let started = false;
  let closed = false;
  let completed = false;
  let state = '';
  const cleanup = () => {
    if (!state || completed) return;
    const pending = state;
    state = '';
    void options.cancel(pending).catch(() => {});
  };
  return {
    start: async () => {
      if (started || closed) return;
      started = true;
      try {
        const result = await options.start();
        state = result.state;
        if (closed) cleanup();
        else options.onResult(result);
      } catch (error) {
        if (!closed) options.onError(error);
      }
    },
    complete: () => {
      completed = true;
    },
    close: () => {
      closed = true;
      cleanup();
    },
  };
}
