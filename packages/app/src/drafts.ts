import type { Storage } from "./model";
import { validDateKey } from "./daily";
import { photoMime } from "./photos";

type ByDate = Record<string, string>;
type Texts = { drafts: ByDate; taskDrafts: ByDate };
type Drafts = Texts & { photoDrafts: ByDate };

export const draftPrefix = (account: string, tab = "") => "doompile:drafts:" + account + ":" + tab + ":";

function map(raw: unknown, image = false): ByDate {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Unreadable draft");
  const values: ByDate = {};
  for (const [day, value] of Object.entries(raw)) {
    if (!value) continue;
    if (!validDateKey(day) || typeof value !== "string") throw new Error("Invalid draft");
    if (image) photoMime(value);
    values[day] = value;
  }
  return values;
}

/** Separate photo bytes so a keystroke never re-encodes megabytes of images.
 * The queue serializes a quick send behind any earlier nonempty draft. */
export class DailyDrafts {
  private queue = Promise.resolve();
  private previous: Partial<Drafts> = {};
  constructor(
    private storage: Storage,
    private prefix: string,
  ) {}
  async load(): Promise<Drafts> {
    const [text, images] = await Promise.all(
      ["text", "photos"].map((key) => this.storage.getItem(this.prefix + key)),
    );
    const fields = JSON.parse(text || '{"drafts":{},"taskDrafts":{}}');
    const result = {
      drafts: map(fields.drafts),
      taskDrafts: map(fields.taskDrafts),
      photoDrafts: map(JSON.parse(images || "{}"), true),
    };
    this.previous = result;
    return result;
  }
  save({ drafts, taskDrafts, photoDrafts }: Drafts) {
    const work = this.queue.then(async () => {
      if (this.previous.drafts !== drafts || this.previous.taskDrafts !== taskDrafts) {
        await this.storage.setItem(
          this.prefix + "text",
          JSON.stringify({ drafts: map(drafts), taskDrafts: map(taskDrafts) }),
        );
        this.previous = { ...this.previous, drafts, taskDrafts };
      }
      if (this.previous.photoDrafts !== photoDrafts) {
        await this.storage.setItem(this.prefix + "photos", JSON.stringify(map(photoDrafts, true)));
        this.previous = { ...this.previous, photoDrafts };
      }
    });
    this.queue = work.catch(() => {});
    return work;
  }
}
