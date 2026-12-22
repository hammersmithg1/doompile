import type { Storage } from "./model";
import { uuidPattern } from "./daily";

export type ContactAccess = "authorized" | "limited" | "denied" | "restricted" | "undetermined";
export type PhoneContact = {
  id: string;
  name: string;
  hint?: string;
  phones?: string[];
  emails?: string[];
};
export interface ContactDriver {
  authorization(): Promise<ContactAccess>;
  requestAccess(): Promise<ContactAccess>;
  lookup(query: string, ids: string[], limit: number): Promise<{ access: ContactAccess; items: PhoneContact[] }>;
}

type State = {
  ready: boolean;
  enabled: boolean;
  access?: ContactAccess;
  busy: boolean;
  error?: string;
  links: ReadonlyMap<string, string>;
  revision: number;
};

export const canReadContacts = ({ enabled, access }: State) =>
  enabled && (access === "authorized" || access === "limited");

const readFailure = "Не удалось открыть контакты. Повтори попытку.";
const writeFailure = "Не удалось сохранить настройки контактов на iPhone. Повтори попытку.";

/** An opt-in per installed account. Only opaque local ID pairs are stored.
 * Authorization is always checked again when returning from iOS Settings. */
export class ContactDirectory {
  private readonly key: string;
  private state: State = {
    enabled: false, ready: false, busy: false, revision: 0, links: new Map(),
  };
  private listeners = new Set<() => void>();
  private request = 0;
  private writes = Promise.resolve();
  constructor(private storage: Storage, account: string, readonly driver?: ContactDriver) {
    this.key = "doompile:prefs:contacts:" + account;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.state;
  private update(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  async load() {
    if (!this.driver || this.state.ready) return;
    const token = ++this.request;
    try {
      const raw = await this.storage.getItem(this.key);
      if (token !== this.request) return;
      const prefs = raw ? JSON.parse(raw) : { enabled: false, links: [] };
      if (typeof prefs?.enabled !== "boolean" || !Array.isArray(prefs.links)) throw new Error();
      const links = new Map<string, string>();
      for (const entry of prefs.links) {
        if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" ||
            !entry[0] || typeof entry[1] !== "string" || !uuidPattern.test(entry[1])) throw new Error();
        links.set(entry[0], entry[1]);
      }
      this.update({ ready: true, enabled: prefs.enabled, links, error: undefined });
      if (this.state.enabled) await this.refresh();
    } catch {
      if (token === this.request) this.update({ error: readFailure });
    }
  }
  private persist() {
    const value = JSON.stringify({ enabled: this.state.enabled, links: [...this.state.links] });
    this.writes = this.writes.then(() => this.storage.setItem(this.key, value))
      .then(() => { if (this.state.error === writeFailure) this.update({ error: undefined }); })
      .catch(() => this.update({ error: writeFailure }));
  }
  retry() {
    if (!this.state.ready) return void this.load();
    if (this.state.error === writeFailure) return this.persist();
    void this.refresh();
  }
  setEnabled(enabled: boolean) {
    if (!this.driver || !this.state.ready || enabled === this.state.enabled) return;
    this.invalidate();
    this.update({ enabled, error: undefined });
    this.persist();
    if (enabled) void this.refresh(true);
  }
  invalidate() {
    this.request++;
    this.update({ access: undefined, busy: false, revision: this.state.revision + 1 });
  }
  async refresh(ask = false) {
    if (!this.driver || !this.state.enabled) return;
    const token = ++this.request;
    this.update({ busy: true });
    try {
      const access = await (ask ? this.driver.requestAccess() : this.driver.authorization());
      if (token === this.request) this.update({
        access, busy: false, revision: this.state.revision + 1,
        ...(this.state.error === readFailure && { error: undefined }),
      });
    } catch {
      if (token === this.request) this.update({ access: undefined, busy: false, error: readFailure });
    }
  }
  async search(query: string, ids: string[] = [], limit = 12) {
    if (!this.driver || !canReadContacts(this.state)) return [];
    const token = this.request;
    const { items, access } = await this.driver.lookup(query, ids, limit);
    if (token !== this.request) return [];
    if (access !== this.state.access) {
      this.update({ access, revision: this.state.revision + 1 });
      return [];
    }
    return items;
  }
  bind(contact: string, noteId: string, previous?: string) {
    if (!canReadContacts(this.state) || !contact || !uuidPattern.test(noteId)) return false;
    const owner = this.state.links.get(contact);
    if (owner === noteId) return true;
    if (owner !== previous) return false;
    this.update({ links: new Map(this.state.links).set(contact, noteId) });
    this.persist();
    return true;
  }
  unlink(noteId: string, contact?: string) {
    const links = new Map(this.state.links);
    for (const [id, person] of links) if (person === noteId && (!contact || contact === id)) links.delete(id);
    if (links.size === this.state.links.size) return;
    this.update({ links });
    this.persist();
  }
}
