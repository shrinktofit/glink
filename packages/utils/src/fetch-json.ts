/**
 * Requests JSON, returning undefined for non-success HTTP responses.
 * JSON parsing, network and cancellation errors propagate to the caller.
 */
export async function fetchJSON(url: string | URL, init?: RequestInit): Promise<unknown> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  const response = await fetch(url, { ...init, headers });
  if (!response.ok) {
    await response.body?.cancel();
    return undefined;
  }
  return response.json();
}
