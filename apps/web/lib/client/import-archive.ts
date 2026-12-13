import { Unzip, UnzipInflate } from "fflate";

const MB = 1024 * 1024;
const maxInput = 120 * MB;
const maxExpanded = 180 * MB;
const maxEntries = 8000;
const maxEntry = (path: string) =>
  /\.(?:png|jpe?g|gif|webp|heic|heif)$/i.test(path)
    ? 40 * MB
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

/** Limit actual streamed output, including entries without a declared size.
 * The virtual file tree never touches the host filesystem. */
export async function collectFiles(files: File[], warn: (message: string) => void) {
  const sources = new Map<string, Uint8Array>();
  let total = 0,
    count = 0;
  if (files.reduce((sum, file) => sum + file.size, 0) > maxInput)
    throw new Error("Выбери файлы общим размером до 120 МБ.");
  const allocate = (name: string, size: number) => {
    if (size > maxEntry(name)) throw new Error("Слишком большой файл · " + name.slice(-90));
    if ((total += size) > maxExpanded)
      throw new Error("После распаковки больше 180 МБ. Раздели экспорт на части.");
  };
  const supported = (path: string) => {
    if (++count > maxEntries) throw new Error("Слишком много файлов. Раздели экспорт на части.");
    if (path.endsWith("/") || /(?:^|\/)(?:__MACOSX\/|\.)/.test(path)) return false;
    if (!accepted.test(path)) {
      warn("Пропуск · " + path.slice(-90));
      return false;
    }
    if (sources.has(path)) throw new Error("Повторяющийся путь · " + path.slice(-90));
    return true;
  };
  for (const file of files) {
    if (!/\.zip$/i.test(file.name)) {
      const path = checkPath(file.webkitRelativePath || file.name);
      if (!supported(path)) continue;
      allocate(path, file.size);
      sources.set(path, new Uint8Array(await file.arrayBuffer()));
      continue;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes[0] !== 80 || bytes[1] !== 75 || bytes.length < 22) throw new Error("ZIP не читается.");
    let open = 0;
    const archive = new Unzip((entry) => {
      const path = checkPath(entry.name);
      if (!supported(path)) return;
      if ((entry.originalSize ?? 0) > maxEntry(path))
        throw new Error("Слишком большой файл · " + path.slice(-90));
      const parts: Uint8Array[] = [];
      let size = 0;
      open++;
      entry.ondata = (error, data, final) => {
        if (error) throw new Error("Не удалось распаковать " + path.slice(-90));
        size += data.length;
        if (size > maxEntry(path)) throw new Error("Слишком большой файл · " + path.slice(-90));
        allocate(path, data.length);
        parts.push(data);
        if (final) {
          if (entry.originalSize && entry.originalSize !== size)
            throw new Error("Повреждён файл · " + path.slice(-90));
          const output = new Uint8Array(size);
          let offset = 0;
          for (const part of parts) {
            output.set(part, offset);
            offset += part.length;
          }
          sources.set(path, output);
          open--;
        }
      };
      entry.start();
    });
    archive.register(UnzipInflate);
    for (let i = 0; i < bytes.length; i += 16384) {
      archive.push(bytes.subarray(i, i + 16384), i + 16384 >= bytes.length);
      if (i && i % (4 * MB) === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (open !== 0) throw new Error("Архив не прочитан полностью.");
  }
  if (!sources.size) throw new Error(unsupported);
  return sources;
}
