export interface AlarmScheduler {
  schedule(name: string, whenMs: number): Promise<void>;
  clear(name: string): Promise<void>;
}

export const chromeAlarmScheduler: AlarmScheduler = {
  async schedule(name, whenMs) {
    await chrome.alarms.create(name, { when: whenMs });
  },
  async clear(name) {
    await chrome.alarms.clear(name);
  },
};
