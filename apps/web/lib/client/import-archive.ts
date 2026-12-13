import { Inflate, strFromU8 } from "fflate";

const MB = 1024 * 1024;
const maxInput = 120 * MB;
const maxExpanded = 180 * MB;
const maxEntries = 8000;
export const voicePath = /\.(?:ogg|opus|oga)$/i;
const maxEntry = (path: string) =>
  /\.zip$/i.test(path)
    ? maxInput
    : /\.(?:png|jpe?g|gif|webp|heic|heif)$/i.test(path)
      ? 40 * MB
      : voicePath.test(path)
        ? 12 * MB
        : /\.(?:json|ics)$/i.test(path)
          ? 18 * MB
          : 2 * MB;
const accepted = /\.(?:md|markdown|csv|txt|ics|png|jpe?g|gif|webp|heic|heif)$|(?:^|\/)result\.json$/i;
const unsupported = "Выбери ZIP, Markdown, текст, CSV, result.json или календарь ICS.";

export function relativePath(from: string, href: string): string | null {
  let link: string;
  try {
    link = decodeURIComponent(href.split(/[?#]/)[0]);
  } catch {
    return null;
  }
  if (!link || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(link) || /[\\\0]/.test(link)) return null;
  const path = from.split("/").slice(0, -1);
  for (const name of link.split("/")) {
    if (name === "..") {
      if (!path.length) return null;
      path.pop();
    } else if (name && name !== ".") path.push(name);
  }
  return path.join("/").normalize("NFC");
}
function checkPath(path: string) {
  const value = path.normalize("NFC").replace(/^(\.\/)+/, "");
  if (!value || value.length > 1800 || /[\\\0]|^(?:\/|[a-z]:)|(?:^|\/)\.\.(?:\/|$)/i.test(value))
    throw new Error("В архиве недопустимое имя файла.");
  return value;
}

// https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT sections 4.3.12 and 4.3.16.
// The directory has the final CRC and length even when a streaming writer
// didn't know them at the time of writing its local header.
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});
const damaged = () => new Error("ZIP повреждён или прочитан не полностью. Экспортируй данные заново.");

function directory(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (at: number) => view.getUint32(at, true);
  const u16 = (at: number) => view.getUint16(at, true);
  const end = bytes.length - 22;
  let eocd = end;
  while (eocd >= Math.max(0, end - 65535) && (u32(eocd) !== 0x06054b50 || u16(eocd + 20) !== end - eocd))
    eocd--;
  if (eocd < Math.max(0, end - 65535)) throw damaged();
  const total = u16(eocd + 10);
  if (u32(eocd + 4) || total !== u16(eocd + 8) || total === 65535)
    throw new Error("Выбери обычный ZIP без шифрования и разделения на тома.");
  if (total > maxEntries) throw new Error("Слишком много файлов. Раздели экспорт на части.");
  let pos = u32(eocd + 16);
  if (pos + u32(eocd + 12) !== eocd) throw damaged();
  const result: {
    path: string;
    method: number;
    size: number;
    crc: number;
    local: number;
    last: number;
    bytes: Uint8Array;
  }[] = [];
  for (let i = 0; i < total; i++) {
    if (pos + 46 > eocd || u32(pos) !== 0x02014b50) throw damaged();
    const flags = u16(pos + 8),
      method = u16(pos + 10);
    if (flags & 1) throw new Error("Сначала сними пароль с ZIP.");
    const size = u32(pos + 24),
      packed = u32(pos + 20),
      crc = u32(pos + 16);
    const start = pos + 46,
      end = start + u16(pos + 28);
    if (end > eocd || end - start > 5400) throw damaged();
    const path = checkPath(strFromU8(bytes.subarray(start, end), !(flags & 2048)));
    const local = u32(pos + 42);
    if (
      local + 30 > eocd ||
      u32(local) !== 0x04034b50 ||
      u16(local + 8) !== method ||
      u16(local + 6) !== flags ||
      u16(local + 26) !== end - start
    )
      throw damaged();
    const body = local + 30 + u16(local + 26) + u16(local + 28);
    if (
      body + packed > u32(eocd + 16) ||
      bytes.subarray(start, end).some((value, j) => value !== bytes[local + 30 + j])
    )
      throw damaged();
    result.push({
      path,
      size,
      method,
      crc,
      local,
      bytes: bytes.subarray(body, body + packed),
      last: body + packed,
    });
    pos = end + u16(pos + 30) + u16(pos + 32);
  }
  if (pos !== eocd) throw damaged();
  result.sort((a, b) => a.local - b.local);
  if (result.some((entry, i) => i > 0 && result[i - 1].last > entry.local)) throw damaged();
  return result;
}

type SavedChat = { type: "saved_messages"; messages: unknown[]; id?: number };

function savedChats(bytes: Uint8Array): SavedChat[] {
  const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const chats: unknown[] = Array.isArray(data?.chats?.list) ? data.chats.list : [data];
  return chats.filter(
    (chat): chat is SavedChat =>
      typeof chat === "object" &&
      chat !== null &&
      "type" in chat &&
      chat.type === "saved_messages" &&
      "messages" in chat &&
      Array.isArray(chat.messages),
  );
}
const telegramIndex = /(?:^|\/)result\.json$/i;
const hidden = /(?:^|\/)(?:__MACOSX\/|\.)/;

/** Limit actual streamed output, including entries without a declared local
 * size. The virtual file tree never touches the host filesystem. */
export async function collectFiles(files: File[], warn: (message: string) => void) {
  const sources = new Map<string, Uint8Array>();
  const telegram = new Map<string, SavedChat[]>();
  // A Notion link must not pick up a Telegram image (or vice versa) when
  // separate archives are selected together.
  const owner = new Map<string, string>();
  function add(path: string, data: Uint8Array, manifest?: string) {
    sources.set(path, data);
    if (manifest) owner.set(path, manifest);
    if (path !== manifest) return;
    try {
      const chats = savedChats(data);
      telegram.set(path, chats);
      if (!chats.length) warn("В result.json нет раздела «Избранное»");
    } catch {
      warn("Не удалось прочитать result.json");
    }
  }
  let total = 0,
    count = 0,
    sincePause = 0;
  if (files.reduce((sum, file) => sum + file.size, 0) > maxInput)
    throw new Error("Выбери файлы общим размером до 120 МБ.");
  const allocate = (name: string, size: number) => {
    if (size > maxEntry(name)) throw new Error("Слишком большой файл · " + name.slice(-90));
    if ((total += size) > maxExpanded)
      throw new Error("После распаковки больше 180 МБ. Раздели экспорт на части.");
  };
  const countEntry = () => {
    if (++count > maxEntries) throw new Error("Слишком много файлов. Раздели экспорт на части.");
  };
  const supported = (path: string, nested: boolean, voice = false) => {
    if (path.endsWith("/") || hidden.test(path)) return false;
    if (!voice && !accepted.test(path) && !(nested && /\.zip$/i.test(path))) {
      warn("Пропуск · " + path.slice(-90));
      return false;
    }
    if (sources.has(path)) throw new Error("Повторяющийся путь · " + path.slice(-90));
    return true;
  };
  const extract = async (archive: Uint8Array, depth = 0) => {
    const entries = directory(archive);
    // Telegram can contain arbitrary attachments from other conversations,
    // including calendars, plain text, zip files and even another result.json.
    // Read the outer index first and only inflate Saved Messages attachments.
    const indexes = entries
      .filter(({ path }) => telegramIndex.test(path) && !hidden.test(path))
      .sort((a, b) => a.path.split("/").length - b.path.split("/").length);
    const first = indexes[0];
    const manifest = first?.path;
    const allowed = new Set<string>();
    if (first) {
      if (indexes[1] && indexes[1].path.split("/").length === first.path.split("/").length)
        throw new Error("В ZIP несколько экспортов Telegram. Выбери их по одному.");
      entries.splice(entries.indexOf(first), 1);
      entries.unshift(first);
      if (
        entries.some(
          (item) =>
            item !== first && /(?:\.(?:md|txt|ics|csv|markdown|zip)$|(?:^|\/)result\.json$)/i.test(item.path),
        )
      )
        warn(
          "Из ZIP с result.json берём только «Избранное», его фото и голосовые. Другие документы выбери отдельно.",
        );
    }
    for (const { path, size, method, crc, bytes } of entries) {
      countEntry();
      if (manifest && path !== manifest && !allowed.has(path)) continue;
      const voice = allowed.has(path) && voicePath.test(path);
      if (voice && size > maxEntry(path)) continue;
      if (!supported(path, depth === 0, voice)) continue;
      allocate(path, size);
      if (method !== 0 && method !== 8)
        throw new Error("Метод сжатия не поддерживается · " + path.slice(-90));
      const output = new Uint8Array(size);
      let offset = 0,
        checksum = -1;
      const append = (data: Uint8Array) => {
        if (offset + data.length > size) throw damaged();
        for (let i = 0; i < data.length; i++)
          checksum = (checksum >>> 8) ^ crcTable[(checksum ^ data[i]) & 255];
        output.set(data, offset);
        offset += data.length;
        sincePause += data.length;
      };
      const stream = method === 8 ? new Inflate(append) : null;
      try {
        for (let i = 0; i < bytes.length; i += 8192) {
          const chunk = bytes.subarray(i, i + 8192);
          if (stream) stream.push(chunk, i + chunk.length >= bytes.length);
          else append(chunk);
          if (sincePause > 3 * MB) {
            sincePause = 0;
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
      } catch {
        throw damaged();
      }
      if (size !== offset || ~checksum >>> 0 !== crc) throw damaged();
      // Some Notion downloads wrap parts in a second ZIP. The same byte and
      // entry limits apply to all parts, without allowing unbounded nesting.
      if (/\.zip$/i.test(path)) await extract(output, depth + 1);
      else add(path, output, manifest);
      if (manifest && path === manifest) {
        const folder = path.slice(0, path.lastIndexOf("/") + 1);
        for (const chat of telegram.get(path) ?? []) {
          for (const item of chat.messages) {
            if (!item || typeof item !== "object" || !("type" in item) || item.type !== "message") continue;
            const data = item as Record<string, unknown>;
            if (typeof data.photo === "string") {
              const target = relativePath(path, data.photo);
              if (target?.startsWith(folder) && /\.(?:png|jpe?g|gif|webp|heic|heif)$/i.test(target))
                allowed.add(target);
            } else if (data.media_type === "voice_message" && typeof data.file === "string") {
              const target = relativePath(path, data.file);
              if (target?.startsWith(folder) && voicePath.test(target)) allowed.add(target);
            }
          }
        }
      }
    }
  };
  for (const file of files) {
    if (/\.zip$/i.test(file.name)) await extract(new Uint8Array(await file.arrayBuffer()));
    else {
      const path = checkPath(file.webkitRelativePath || file.name);
      countEntry();
      if (!supported(path, false)) continue;
      allocate(path, file.size);
      add(path, new Uint8Array(await file.arrayBuffer()), telegramIndex.test(path) ? path : undefined);
    }
  }
  if (!sources.size) throw new Error(unsupported);
  return { files: sources, owner, telegram };
}
