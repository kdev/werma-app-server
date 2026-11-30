import { fetchUpCount } from './gatus-client.js';

const instance = { name: 'home', url: 'http://gatus.local/status', headers: { 'X-Token': 't' } };

const respond = (body: unknown, init?: ResponseInit) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(typeof body === 'string' ? body : JSON.stringify(body), init),
  );

afterEach(() => vi.restoreAllMocks());

describe('fetchUpCount', () => {
  it('counts monitors by their latest result and skips those without one', async () => {
    const fetch = respond([
      { name: 'a', results: [{ success: true }] },
      { name: 'b', results: [{ success: true }, { success: false }] },
      { name: 'c', results: [] },
      { name: 'd', results: null },
      { name: 'e', results: [{ success: false }, { success: true }] },
    ]);
    expect(await fetchUpCount(instance, 1000)).toEqual({ up: 2, total: 3 });

    const [url, init] = fetch.mock.calls[0];
    expect((url as URL).href).toBe(
      'http://gatus.local/status/api/v1/endpoints/statuses?page=1&pageSize=1',
    );
    expect(init?.headers).toMatchObject({ 'X-Token': 't' });
  });

  it('fails on an HTTP error', async () => {
    respond('nope', { status: 500 });
    await expect(fetchUpCount(instance, 1000)).rejects.toThrow('home: HTTP 500');
  });

  it('fails on a response that is not JSON', async () => {
    respond('<html>');
    await expect(fetchUpCount(instance, 1000)).rejects.toThrow('not JSON');
  });

  it('fails on an unexpected format', async () => {
    respond({ endpoints: [] });
    await expect(fetchUpCount(instance, 1000)).rejects.toThrow('unexpected response format');
  });

  it('fails when the instance does not answer in time', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_, init) =>
        new Promise((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)),
        ),
    );
    await expect(fetchUpCount(instance, 20)).rejects.toThrow(/^home: /);
  });
});
