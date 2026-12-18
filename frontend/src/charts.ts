import { readSetting, writeSetting } from "./storage";

const STORAGE_KEY = "tangents-charts";

export function loadCharts(): boolean {
  return readSetting(STORAGE_KEY) === "1";
}

export function saveCharts(enabled: boolean) {
  writeSetting(STORAGE_KEY, enabled ? "1" : "0");
}
