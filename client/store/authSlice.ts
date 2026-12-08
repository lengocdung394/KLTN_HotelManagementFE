import { createSlice, PayloadAction } from "@reduxjs/toolkit";
import { getAuthSessionItem, removeAuthSessionItem, setAuthSessionItem } from "../lib/authStorage";

interface AuthState {
  token: string | null;
  fullName: string | null;
  email: string | null;
  position: string | null;
  hotelId: string | null;
  hotelName: string | null;
  employeeId: string | null;
  roles: string[];
}

type JwtPayload = {
  roles?: unknown;
  authorities?: unknown;
  authority?: unknown;
  role?: unknown;
  scope?: unknown;
  hotelId?: number | string | null;
  hotelName?: string | null;
  employeeId?: number | string | null;
  employeeID?: number | string | null;
  employee_id?: number | string | null;
  staffId?: number | string | null;
  staffID?: number | string | null;
  userId?: number | string | null;
  adminId?: number | string | null;
  adminID?: number | string | null;
  accountId?: number | string | null;
  id?: number | string | null;
  sub?: number | string | null;
};

export const getRolesFromToken = (token: string | null) => {
  if (!token) return [];

  try {
    const encodedPayload = token.split(".")[1];
    if (!encodedPayload) return [];
    const normalizedPayload = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
    const paddedPayload = normalizedPayload.padEnd(normalizedPayload.length + ((4 - normalizedPayload.length % 4) % 4), "=");
    const payloadBytes = Uint8Array.from(atob(paddedPayload), (character) => character.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as JwtPayload;
    const candidates: unknown[] = [
      payload.roles,
      payload.authorities,
      payload.authority,
      payload.role,
      payload.scope,
    ];
    const roles = new Set<string>();
    const collectRoles = (value: unknown) => {
      if (typeof value === "string") {
        value.split(/[,\s]+/).forEach((candidate) => {
          const role = candidate.trim().toUpperCase();
          if (/^ROLE_[A-Z0-9_]+$/.test(role)) roles.add(role);
        });
        return;
      }
      if (Array.isArray(value)) {
        value.forEach(collectRoles);
        return;
      }
      if (value && typeof value === "object") {
        const authority = value as { authority?: unknown; role?: unknown };
        collectRoles(authority.authority);
        collectRoles(authority.role);
      }
    };
    candidates.forEach(collectRoles);
    return [...roles];
  } catch {
    return [];
  }
};

const getHotelFromToken = (token: string | null) => {
  if (!token) return { hotelId: null, hotelName: null };

  try {
    const encodedPayload = token.split(".")[1];
    if (!encodedPayload) return { hotelId: null, hotelName: null };
    const normalizedPayload = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
    const paddedPayload = normalizedPayload.padEnd(normalizedPayload.length + ((4 - normalizedPayload.length % 4) % 4), "=");
    const payloadBytes = Uint8Array.from(atob(paddedPayload), (character) => character.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as JwtPayload;
    return {
      hotelId: payload.hotelId == null ? null : String(payload.hotelId),
      hotelName: payload.hotelName?.trim() || null,
    };
  } catch {
    return { hotelId: null, hotelName: null };
  }
};

const getEmployeeIdFromToken = (token: string | null) => {
  if (!token) return null;

  try {
    const encodedPayload = token.split(".")[1];
    if (!encodedPayload) return null;
    const normalizedPayload = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
    const paddedPayload = normalizedPayload.padEnd(normalizedPayload.length + ((4 - normalizedPayload.length % 4) % 4), "=");
    const payload = JSON.parse(atob(paddedPayload)) as JwtPayload;
    const employeeId = payload.employeeId
      ?? payload.employeeID
      ?? payload.employee_id
      ?? payload.staffId
      ?? payload.staffID
      ?? payload.userId
      ?? payload.adminId
      ?? payload.adminID
      ?? payload.accountId
      ?? payload.id
      ?? payload.sub;
    return employeeId == null ? null : String(employeeId);
  } catch {
    return null;
  }
};

const initialToken = getAuthSessionItem("accessToken");

const initialState: AuthState = {
  token: initialToken,
  fullName: getAuthSessionItem("fullName"),
  email: getAuthSessionItem("email"),
  position: getAuthSessionItem("position"),
  ...getHotelFromToken(initialToken),
  employeeId: getEmployeeIdFromToken(initialToken) ?? getAuthSessionItem("id"),
  roles: getRolesFromToken(initialToken),
};

const authSlice = createSlice({
  name: "auth",
  initialState,
  reducers: {
    
    setCredentials: (state, action: PayloadAction<{ id: string; token: string; fullName: string; email: string; position: string }>) => {
      state.token = action.payload.token;
      state.fullName = action.payload.fullName;
      state.email = action.payload.email;
      state.position = action.payload.position;
      const hotel = getHotelFromToken(action.payload.token);
      state.hotelId = hotel.hotelId;
      state.hotelName = hotel.hotelName;
      state.employeeId = getEmployeeIdFromToken(action.payload.token);
      state.roles = getRolesFromToken(action.payload.token);
      if (action.payload.id != null) {
        state.employeeId = String(action.payload.id);
        setAuthSessionItem("id", String(action.payload.id));
      }
      setAuthSessionItem("accessToken", action.payload.token);
      setAuthSessionItem("fullName", action.payload.fullName);
      setAuthSessionItem("email", action.payload.email);
      setAuthSessionItem("position", action.payload.position);
    },
    updateProfile: (state, action: PayloadAction<{ fullName: string; email: string; position: string }>) => {
      state.fullName = action.payload.fullName;
      state.email = action.payload.email;
      state.position = action.payload.position;
      setAuthSessionItem("fullName", action.payload.fullName);
      setAuthSessionItem("email", action.payload.email);
      setAuthSessionItem("position", action.payload.position);
    },
    logout: (state) => {
      state.token = null;
      state.fullName = null;
      state.email = null;
      state.position = null;
      state.hotelId = null;
      state.hotelName = null;
      state.employeeId = null;
      state.roles = [];
      ["accessToken", "fullName", "email", "position", "id", "userId", "hotelId", "employeeId"]
        .forEach(removeAuthSessionItem);
      sessionStorage.removeItem("accountPassword");
    },
  },
});

export const { setCredentials, updateProfile, logout } = authSlice.actions;
export default authSlice.reducer;