import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSuggestions, saveSuggestions } from "./suggestions";

describe("Suggestions setting", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, String(value)),
      removeItem: (key: string) => void store.delete(key),
      clear: () => store.clear(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is on when nothing is saved", () => {
    expect(loadSuggestions()).toBe(true);
  });

  it("remembers being turned off and on again", () => {
    saveSuggestions(false);
    expect(loadSuggestions()).toBe(false);
    saveSuggestions(true);
    expect(loadSuggestions()).toBe(true);
  });

  it("is on and saving does not throw when the browser blocks saved data", () => {
    const refuse = () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
    vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse, clear: refuse, key: refuse });
    expect(loadSuggestions()).toBe(true);
    expect(() => saveSuggestions(false)).not.toThrow();
  });
});
