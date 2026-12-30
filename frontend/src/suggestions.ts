import { readSetting, writeSetting } from "./storage";

const STORAGE_KEY = "tangents-suggestions";

/** Ghost cards for suggested side chats: on unless turned off (and on when saved data is blocked). */
export function loadSuggestions(): boolean {
  return readSetting(STORAGE_KEY) !== "0";
}

export function saveSuggestions(enabled: boolean) {
  writeSetting(STORAGE_KEY, enabled ? "1" : "0");
}
