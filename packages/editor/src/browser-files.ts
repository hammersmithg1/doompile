import { fileMime, fileName, maxBatch, maxFileBytes, maxPhotoBytes, type LocalAttachment } from "./attachments";

export function readData(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Не удалось прочитать файл."));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

const raster = /^image\/(?:jpeg|png|webp|gif|heic|heif|tiff|avif)$/i;
// The iframe allows only local data. Decode the raster before crossing
// the bridge, removing GPS, EXIF and other metadata at the source.
export async function browserPhoto(file: File): Promise<string> {
  if (!raster.test(file.type) || file.size > 40 * 1024 * 1024)
    throw new Error("Выбери фотографию до 40 МБ.");
  const image = new Image();
  image.src = await readData(file);
  await image.decode();
  const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Не удалось подготовить фотографию.");
  if (file.type === "image/png") {
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL("image/png");
    if (png.length < 2100000) return png;
  }
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.87, 0.68, 0.5]) {
    const data = canvas.toDataURL("image/jpeg", quality);
    if (data.length < maxPhotoBytes * 4 / 3) return data;
  }
  throw new Error("Не удалось уменьшить фотографию.");
}

export async function browserFiles(files: File[]): Promise<LocalAttachment[]> {
  if (files.length > maxBatch || files.some(file => !file.size ||
    file.size > (raster.test(file.type) ? 40 * 1024 * 1024 : maxFileBytes)))
    throw new Error("Выбери до 8 файлов. До 16 МБ на файл или 40 МБ на фото.");
  const result: LocalAttachment[] = [];
  let size = 0;
  for (const file of files) {
    const data = raster.test(file.type) ? await browserPhoto(file) :
      await readData(file.slice(0, file.size, fileMime));
    size += data.length;
    if (size > maxFileBytes * 4 / 3 + maxBatch * 64)
      throw new Error("Добавь файлы частями, до 16 МБ за раз.");
    result.push({ data, name: fileName(file.name) });
  }
  return result;
}

export function chooseBrowserFiles(): Promise<LocalAttachment[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.oncancel = () => resolve([]);
    input.onchange = () => browserFiles(Array.from(input.files ?? [])).then(resolve, reject);
    input.click();
  });
}
