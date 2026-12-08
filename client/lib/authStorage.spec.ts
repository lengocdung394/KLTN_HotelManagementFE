import { afterEach, describe, expect, it, vi } from "vitest";
import { getAuthSessionItem, removeAuthSessionItem, setAuthSessionItem } from "./authStorage";

const createStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
};

const setTabStorage = (localStorage: ReturnType<typeof createStorage>, sessionStorage = createStorage()) => {
  vi.stubGlobal("window", { localStorage, sessionStorage });
  return sessionStorage;
};

afterEach(() => vi.unstubAllGlobals());

describe("tab-scoped auth storage", () => {
  it("migrates a legacy token out of shared local storage", () => {
    const localStorage = createStorage();
    localStorage.setItem("accessToken", "legacy-token");
    const sessionStorage = setTabStorage(localStorage);

    expect(getAuthSessionItem("accessToken")).toBe("legacy-token");
    expect(sessionStorage.getItem("accessToken")).toBe("legacy-token");
    expect(localStorage.getItem("accessToken")).toBeNull();
  });

  it("keeps tokens isolated between tabs while retaining them on reload", () => {
    const localStorage = createStorage();
    const firstTabStorage = setTabStorage(localStorage);
    setAuthSessionItem("accessToken", "manager-token");

    expect(getAuthSessionItem("accessToken")).toBe("manager-token");
    setTabStorage(localStorage);
    expect(getAuthSessionItem("accessToken")).toBeNull();

    setTabStorage(localStorage, firstTabStorage);
    expect(getAuthSessionItem("accessToken")).toBe("manager-token");
  });

  it("removes only the current tab's auth token and preserves shared app data", () => {
    const localStorage = createStorage();
    const sessionStorage = setTabStorage(localStorage);
    sessionStorage.setItem("accessToken", "manager-token");
    localStorage.setItem("shared-preference", "dark");

    removeAuthSessionItem("accessToken");

    expect(sessionStorage.getItem("accessToken")).toBeNull();
    expect(localStorage.getItem("shared-preference")).toBe("dark");
  });
});
