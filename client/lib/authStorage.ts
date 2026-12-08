const LEGACY_AUTH_KEYS = [
  "accessToken",
  "fullName",
  "email",
  "position",
  "id",
  "userId",
  "hotelId",
  "employeeId",
];

export const getAuthSessionItem = (key: string): string | null => {
  if (typeof window === "undefined") return null;

  const sessionValue = window.sessionStorage.getItem(key);
  if (sessionValue !== null) return sessionValue;

  const legacyValue = window.localStorage.getItem(key);
  if (legacyValue !== null && LEGACY_AUTH_KEYS.includes(key)) {
    window.sessionStorage.setItem(key, legacyValue);
    window.localStorage.removeItem(key);
  }
  return legacyValue;
};

export const setAuthSessionItem = (key: string, value: string) => {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(key, value);
  window.localStorage.removeItem(key);
};

export const removeAuthSessionItem = (key: string) => {
  if (typeof window === "undefined") return;
  window.sessionStorage.removeItem(key);
  window.localStorage.removeItem(key);
};
