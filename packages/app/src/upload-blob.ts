import { fetchWithTimeout } from "./network";

const partBytes = 8 * 1024 * 1024;

/** The final response is the ordinary file or recording receipt. A 202
 * acknowledges just one part and must never confirm a recording upload. */
export async function uploadBlob(
  url: string,
  headers: Record<string, string>,
  body: Blob,
  timeout: number,
) {
  const send = (
    method: string,
    data: Blob,
    extra: Record<string, string> = {},
  ) =>
    fetchWithTimeout(
      url,
      {
        method,
        body: data,
        credentials: "same-origin",
        cache: "no-store",
        headers: { ...headers, ...extra },
      },
      timeout,
    );
  if (body.size <= partBytes) return send("PUT", body);
  let uploadId = "";
  for (let start = 0; start < body.size; start += partBytes) {
    const end = Math.min(start + partBytes, body.size);
    const response = await send("POST", body.slice(start, end), {
      "Content-Range": "bytes " + start + "-" + (end - 1) + "/" + body.size,
      ...(uploadId && { "X-Doompile-Upload-ID": uploadId }),
    });
    if (response.status === 405 && !start) {
      // A server without multipart support has not written a partial file.
      await response.body?.cancel();
      return send("PUT", body);
    }
    if (!response.ok) return response;
    if (end === body.size && response.status === 200) return response;
    if (response.status !== 202 || end === body.size) break;
    const receipt = await response.json();
    if (
      receipt.received !== end ||
      typeof receipt.uploadId !== "string" ||
      !receipt.uploadId ||
      (uploadId && receipt.uploadId !== uploadId)
    )
      break;
    uploadId = receipt.uploadId;
  }
  throw new Error("Сервер не подтвердил загрузку файла.");
}
