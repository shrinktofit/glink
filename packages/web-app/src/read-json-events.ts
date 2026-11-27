/** Read a newline-delimited JSON stream, rejecting partial events on disconnect. */
export async function* readJsonEvents<T>(response: Response, interrupted: string) {
  if (!response.ok) {
    throw new Error((await response.json() as { error: string }).error);
  }
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const event = JSON.parse(buffer.slice(0, newline)) as T;
        buffer = buffer.slice(newline + 1);
        yield event;
      }
      if (done) {
        break;
      }
    }
  } catch (cause: unknown) {
    throw new Error(interrupted, { cause });
  } finally {
    reader.releaseLock();
  }
  if (buffer.trim()) {
    throw new Error(interrupted);
  }
}
