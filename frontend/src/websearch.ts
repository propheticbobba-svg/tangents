import { readSetting, writeSetting } from "./storage";

const STORAGE_KEY = "tangents-web-search";

export function loadWebSearch(): boolean {
  return readSetting(STORAGE_KEY) === "1";
}

export function saveWebSearch(enabled: boolean) {
  writeSetting(STORAGE_KEY, enabled ? "1" : "0");
}
