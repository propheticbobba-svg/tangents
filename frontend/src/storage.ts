// Remembered settings. Some browsers (site data blocked, strict privacy modes) throw on any
// localStorage access, even reading the property, so both calls swallow the error: a failed
// read falls back to the caller's default, a failed write leaves the choice in memory only.

export function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeSetting(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered after the page closes; the choice still applies for now.
  }
}
