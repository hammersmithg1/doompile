// React Native's AbortSignal does not implement the browser timeout() helper.
export async function fetchWithTimeout(url: string, init: RequestInit = {}, milliseconds = 15000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), milliseconds);
  try { return await fetch(url, { ...init, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}
