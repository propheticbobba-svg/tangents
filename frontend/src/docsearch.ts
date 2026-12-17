import { readSetting, writeSetting } from "./storage";

const STORAGE_KEY = "tangents-doc-search";

export function loadDocSearch(): boolean {
  return readSetting(STORAGE_KEY) === "1";
}

export function saveDocSearch(enabled: boolean) {
  writeSetting(STORAGE_KEY, enabled ? "1" : "0");
}
