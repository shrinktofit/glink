import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchJSON } from '../src/fetch-json.ts';

afterEach(() => vi.unstubAllGlobals());

describe('JSON fetch request defaults and error propagation', () => {
  it('can report unsuccessful API requests without treating them as empty evidence', async () => {
    /// @case An authenticated API consumer opts in to HTTP errors and receives a 401.
    /// @expect Release the response and report its status rather than returning undefined.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 401 })));
    await expect(fetchJSON('https://example.invalid/api', { throwHttpErrors: true }))
      .rejects.toThrow('HTTP 401');
  });

  it('defaults to JSON while forwarding the request options and caller headers', async () => {
    /// @case A caller sends a body, custom header and cancellation signal.
    /// @expect Preserve all options, add Accept: application/json and return the parsed value.
    const fetch = vi.fn().mockResolvedValue(new Response('{"version":"1.2.3"}'));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    const headers = new Headers({ 'X-Request-ID': 'fixture' });
    const url = new URL('https://example.invalid/api');
    expect(await fetchJSON(url, {
      method: 'POST',
      body: '{}',
      headers,
      signal,
    })).toEqual({ version: '1.2.3' });
    expect(fetch).toHaveBeenCalledOnce();
    const [input, init] = fetch.mock.calls[0];
    expect(input).toBe(url);
    expect(init).toMatchObject({ method: 'POST', body: '{}', signal });
    expect(init.headers.get('Accept')).toBe('application/json');
    expect(init.headers.get('X-Request-ID')).toBe('fixture');
    expect(headers.has('Accept')).toBe(false);
  });

  it('preserves an explicitly supplied Accept header', async () => {
    /// @case A caller requests a specific JSON media type using a differently cased header.
    /// @expect Keep that media type instead of replacing it with the generic default.
    const fetch = vi.fn().mockResolvedValue(new Response('[]'));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchJSON('https://example.invalid/api', {
      headers: [['accept', 'application/problem+json']],
    })).toEqual([]);
    expect(fetch.mock.calls[0][1].headers.get('Accept')).toBe('application/problem+json');
  });

  it('releases non-success response bodies and returns undefined', async () => {
    /// @case An HTTP endpoint returns a non-JSON 404 response with a streaming body.
    /// @expect Release the body without parsing it and leave the HTTP miss as undefined.
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }), { status: 404 });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    expect(await fetchJSON('https://example.invalid/api')).toBeUndefined();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each(['<html>Not JSON</html>', '{"incomplete":'])('rejects invalid JSON: %s', async (body) => {
    /// @case An HTTP success response contains HTML or truncated JSON.
    /// @expect Reject with SyntaxError so each caller decides whether it means a mismatch.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body)));
    await expect(fetchJSON('https://example.invalid/api')).rejects.toBeInstanceOf(SyntaxError);
  });

  it.each([
    new TypeError('Network fixture failure'),
    new DOMException('Request fixture canceled', 'AbortError'),
  ])('propagates fetch failures unchanged: %s', async (error) => {
    /// @case The underlying fetch fails because of networking or cancellation.
    /// @expect Preserve the original rejection rather than converting it to missing data.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(error));
    await expect(fetchJSON('https://example.invalid/api')).rejects.toBe(error);
  });
});
