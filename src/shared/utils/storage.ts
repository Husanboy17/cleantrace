export interface KeyValueStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

export const chromeLocalStorage: KeyValueStorage = {
  async get(key) {
    const result = await chrome.storage.local.get(key);
    return result[key];
  },
  async set(key, value) {
    await chrome.storage.local.set({ [key]: value });
  },
  async remove(key) {
    await chrome.storage.local.remove(key);
  },
};

export function createMemoryStorage(initial: Record<string, unknown> = {}): KeyValueStorage & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(initial));
  const clone = <T>(value: T): T => (value === undefined ? value : (structuredClone(value) as T));
  return {
    data,
    get: async (key) => clone(data.get(key)),
    set: async (key, value) => {
      data.set(key, clone(value));
    },
    remove: async (key) => {
      data.delete(key);
    },
  };
}
