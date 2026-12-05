/**
 * Requests JSON; HTTP failures return undefined unless throwHttpErrors is enabled.
 * JSON parsing, network and cancellation errors propagate to the caller.
 */
export async function fetchJSON(
  url: string | URL, init?: RequestInit & { throwHttpErrors?: boolean },
): Promise<unknown> {
  const { throwHttpErrors, ...request } = init ?? {};
  const headers = new Headers(request.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  const response = await fetch(url, { ...request, headers });
  if (!response.ok) {
    await response.body?.cancel();
    if (throwHttpErrors) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
    }
    return undefined;
  }
  return response.json();
}
