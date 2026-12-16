import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "@/components/ui/use-toast";
import { localizedText } from "../i18n";
import { Baby, BedDouble, Building2, CalendarDays, Check, ChevronLeft, ChevronRight, Coins, ImagePlus, Info, MoreHorizontal, Pencil, Plus, RotateCcw, Save, Search, SlidersHorizontal, Sparkles, Star, Upload, Users, X } from "lucide-react";
import BuildingManagementPanel from "../components/BuildingManagementPanel";
import FloorManagementPanel from "../components/FloorManagementPanel";
import EventPricingCalendar from "../components/EventPricingCalendar";
import RoomListTab from "../components/RoomListTab";
import RoomDetailModal, { type RoomDetailsData } from "../components/RoomDetailModal";
import BulkImportDialog from "../components/BulkImportDialog";
import RoomImportProgressCard from "../components/RoomImportProgressCard";
import RoomEditForm, { type RoomEditDraft } from "../components/RoomEditForm";
import type { CatalogEntryMode } from "../components/CatalogEntryDialog";
import ClearSearchButton from "../components/ClearSearchButton";
import { Label } from "@radix-ui/react-label";
import { useCreateRoomMutation, useGetAllBedTypesQuery, useGetRoomStatusesQuery, useGetRoomTypeDetailQuery, useGetRoomTypesQuery, useGetRoomsByCurrentHotelQuery, useUpdateRoomMutation, useUpdateRoomStatusMutation } from "../services/roomApi";
import { useGetAllAmenitiesQuery } from "../services/amenityApi.ts";
import { useCreateBuildingMutation, useDeleteBuildingMutation, useGetBuildingsByCurrentHotelQuery, useUpdateBuildingMutation } from "../services/buildingApi";
import { useCreateFloorMutation, useDeleteFloorMutation, useGetFloorsByBuildingIdQuery, useGetFloorsByHotelIdQuery, useUpdateFloorMutation } from "../services/floorApi";
import { useGetBranchRoomPoliciesQuery, useUpdateBranchRoomPolicyMutation } from "../services/branchRoomPolicyApi";
import { useAppDispatch, useAppSelector } from "../store/hooks";
import { baseApi } from "../services/baseApi";
import { bindHotelSocketEvents } from "../lib/socket";
import { downloadBuildingTemplate, downloadFloorTemplate, downloadRoomTemplate, parseRoomImportArchive, type RoomImportOptions, type RoomImportRowResult } from "../lib/roomBulkImport";
import {
  getRoomAmenityTranslationKey,
  getRoomBedTypeTranslationKey,
  localizeRoomNamePrefix,
} from "../lib/roomLocalization";
import { formatVnd } from "../lib/currency";
import { addActionButtonClassName, editIconButtonClassName } from "../lib/actionButtonStyles";
import { hasBranchManagementRole } from "../lib/employeeRoles";
import { getRoomImportErrorMessage, getRoomImportStatus, isRoomImportFinished, startRoomImport } from "../services/roomImportApi";
import { uploadRoomImagesToCloudinary } from "../services/cloudinaryUploadApi";

type ImportedRoomRow = Record<string, string>;
type ImportTarget = "buildings" | "floors";
type RoomSocketImportProgress = {
  taskId: string;
  percent: number | null;
  message: string;
  completed: boolean;
  rows: RoomImportRowResult[];
};

const parseRoomSocketImportProgress = (data: unknown, translate: (key: string, options?: Record<string, unknown>) => string): RoomSocketImportProgress => {
  const payload = data && typeof data === "object" ? data as Record<string, unknown> : {};
  const detailItems = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.details) ? payload.details : [];
  const rows = detailItems.map((item, index): RoomImportRowResult => {
    const detail = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const readString = (...keys: string[]) => {
      const value = keys.map((key) => detail[key]).find((candidate) => candidate !== undefined && candidate !== null);
      return typeof value === "string" || typeof value === "number" ? String(value) : "";
    };
    const rowNumber = Number(readString("rowNumber", "row", "lineNumber", "excelRow")) || index + 1;
    const roomNumber = readString("roomNumber", "roomNo", "roomCode", "roomId", "number");
    const rawStatus = readString("status", "result", "state").trim().toLocaleLowerCase();
    const explicitResult = [detail.passed, detail.success, detail.isSuccess, detail.valid, detail.isValid, detail.imported]
      .find((value) => typeof value === "boolean");
    const passed = typeof explicitResult === "boolean"
      ? explicitResult
      : ["success", "succeeded", "completed", "pass", "passed", "valid", "imported"].includes(rawStatus);
    const message = readString("message", "error", "reason", "detail", "description");
    return {
      rowNumber: Number.isFinite(rowNumber) ? rowNumber : index + 1,
      roomNumber,
      passed,
      ...(!passed ? { message: message || (rawStatus ? translate("room.importProgress.statusLabel", { status: rawStatus }) : translate("room.importProgress.rowMissingStatus")) } : {}),
    };
  });
  const percentValue = payload.percent ?? payload.percentage ?? payload.progress;
  const percent = typeof percentValue === "number" && Number.isFinite(percentValue)
    ? Math.min(100, Math.max(0, percentValue))
    : null;
  const rawTaskStatus = String(payload.status ?? "").trim().toUpperCase();
  return {
    taskId: typeof payload.taskId === "string" || typeof payload.taskId === "number" ? String(payload.taskId) : "",
    percent,
    message: typeof payload.message === "string" ? payload.message : translate("room.importProgress.waitingForProgress"),
    completed: payload.completed === true ||
      (percent !== null && percent >= 100) ||
      ["COMPLETED", "COMPLETE", "SUCCESS", "SUCCEEDED", "FAILED", "ERROR", "DONE"].includes(rawTaskStatus),
    rows,
  };
};

const normalizeImportedValue = (value: string) => value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "").trim();
const getImportedValue = (row: ImportedRoomRow, names: string[]) =>
  names.map(normalizeImportedValue).map((name) => row[name]).find((value) => value?.trim())?.trim() ?? "";

const parseCsv = (text: string): ImportedRoomRow[] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const nextCharacter = text[index + 1];
    if (character === '"' && quoted && nextCharacter === '"') { cell += '"'; index += 1; continue; }
    if (character === '"') { quoted = !quoted; continue; }
    if (character === "," && !quoted) { row.push(cell.trim()); cell = ""; continue; }
    if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && nextCharacter === "\n") index += 1;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = []; cell = ""; continue;
    }
    cell += character;
  }
  if (cell || row.length > 0) { row.push(cell.trim()); rows.push(row); }
  const headers = (rows.shift() ?? []).map(normalizeImportedValue);
  return rows.map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])));
};

const readImportRows = async (file: File) => file.name.toLowerCase().endsWith(".csv")
  ? parseCsv(await file.text())
  : parseXlsx(await file.arrayBuffer());

const readZipEntry = async (data: ArrayBuffer, entryName: string) => {
  const bytes = new Uint8Array(data);
  const view = new DataView(data);
  let endOffset = -1;
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 65557); index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) { endOffset = index; break; }
  }
  if (endOffset < 0) throw new Error("File Excel không hợp lệ.");
  const entryCount = view.getUint16(endOffset + 10, true);
  const directoryOffset = view.getUint32(endOffset + 16, true);
  let cursor = directoryOffset;
  for (let entry = 0; entry < entryCount; entry += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break;
    const compression = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = new TextDecoder().decode(bytes.slice(cursor + 46, cursor + 46 + nameLength));
    cursor += 46 + nameLength + extraLength + commentLength;
    if (name !== entryName) continue;
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const compressed = bytes.slice(localOffset + 30 + localNameLength + localExtraLength, localOffset + 30 + localNameLength + localExtraLength + compressedSize);
    if (compression === 0) return compressed;
    if (compression === 8) return new Uint8Array(await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
    throw new Error("Định dạng nén Excel không được hỗ trợ.");
  }
  return null;
};

const parseXlsx = async (data: ArrayBuffer): Promise<ImportedRoomRow[]> => {
  const sharedXml = await readZipEntry(data, "xl/sharedStrings.xml");
  const sheetXml = await readZipEntry(data, "xl/worksheets/sheet1.xml");
  if (!sheetXml) throw new Error("Không tìm thấy bảng dữ liệu trong file Excel.");
  const parser = new DOMParser();
  const sharedStrings = sharedXml ? Array.from(parser.parseFromString(new TextDecoder().decode(sharedXml), "application/xml").querySelectorAll("si")).map((item) => item.textContent?.trim() ?? "") : [];
  const sheet = parser.parseFromString(new TextDecoder().decode(sheetXml), "application/xml");
  const rows = Array.from(sheet.querySelectorAll("row")).map((row) => {
    const values: string[] = [];
    Array.from(row.querySelectorAll(":scope > c")).forEach((cell) => {
      const reference = cell.getAttribute("r") ?? "";
      const column = reference.replace(/\d/g, "");
      const columnIndex = [...column].reduce((total, character) => total * 26 + character.charCodeAt(0) - 64, 0) - 1;
      const raw = cell.querySelector("v")?.textContent ?? cell.querySelector("t")?.textContent ?? "";
      values[columnIndex] = cell.getAttribute("t") === "s" ? sharedStrings[Number(raw)] ?? "" : raw;
    });
    return values;
  });
  const headers = (rows.shift() ?? []).map(normalizeImportedValue);
  return rows.map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])));
};

const buildingCodes = ["A", "B", "C", "D"] as const;
type Building = { id: string; name: string };
const initialBuildings: Building[] = buildingCodes.map((id) => ({ id, name: `Tòa ${id}` }));
type Room = RoomDetailsData;
type RoomBedConfiguration = { bedTypeId: number; name?: string; quantity: number };

const parseRoomBedConfiguration = (
  value: unknown,
  bedTypes: Array<{ id?: number; name?: string; bedTypeName?: string }> = [],
): RoomBedConfiguration | null => {
  if (!value || typeof value !== "object") return null;

  const bed = value as Record<string, unknown>;
  const bedType = bed.bedType && typeof bed.bedType === "object"
    ? bed.bedType as Record<string, unknown>
    : {};
  const nameValue = bed.bedTypeName ?? bedType.name ?? bed.name;
  const name = typeof nameValue === "string" ? nameValue.trim() : "";
  const matchingBedType = bedTypes.find((item) =>
    Number(item.id) === Number(bed.bedTypeId ?? bedType.id ?? bed.id)
    || normalizeText(item.name ?? item.bedTypeName ?? "") === normalizeText(name),
  );
  const bedTypeId = Number(bed.bedTypeId ?? bedType.id ?? bed.id ?? matchingBedType?.id);
  const quantity = Number(bed.quantity ?? bed.bedQuantity ?? 1);

  if (!Number.isSafeInteger(bedTypeId) || bedTypeId <= 0 || !Number.isSafeInteger(quantity) || quantity <= 0) {
    return null;
  }

  const resolvedName = name || matchingBedType?.name || matchingBedType?.bedTypeName;
  return { bedTypeId, quantity, ...(resolvedName ? { name: resolvedName } : {}) };
};

const deduplicateRoomBedConfigurations = (beds: RoomBedConfiguration[]) => {
  const uniqueBeds = new Map<string, RoomBedConfiguration>();
  beds.forEach((bed) => {
    const key = normalizeText(bed.name ?? "") || `id:${bed.bedTypeId}`;
    const existing = uniqueBeds.get(key);
    if (!existing || bed.quantity > existing.quantity) {
      uniqueBeds.set(key, bed);
    }
  });
  return [...uniqueBeds.values()];
};

const employees = ["Nguyễn Thị Mai", "Lê Thị Hương", "Phạm Ngọc Anh", "Trần Minh Tú"];
const statuses = ["Sẵn sàng", "Đang dọn", "Đang ở", "Bảo trì"];
const statusStyle: Record<string, string> = { "Sẵn sàng": "bg-emerald-50 text-emerald-700", "Đang dọn": "bg-amber-50 text-amber-700", "Đang ở": "bg-blue-50 text-blue-700", "Bảo trì": "bg-rose-50 text-rose-700" };
const roomTypeLabels: Record<string, string> = {
  STANDARD: "Phòng Tiêu Chuẩn",
  DELUXE: "Phòng Cao Cấp",
  SUITE: "Phòng Thượng Hạng",
  FAMILY: "Phòng Gia Đình",
};
const roomTypeAliases: Record<string, string> = {
  "Standard Room": "STANDARD",
  "Deluxe Room": "DELUXE",
  "Superior Room": "DELUXE",
  "Suite Room": "SUITE",
  "Family Room": "FAMILY",
};
const roomTypeValues: Record<string, string> = {
  ...Object.fromEntries(Object.entries(roomTypeLabels).map(([value, label]) => [label, value])),
  ...roomTypeAliases,
};
const statusLabels: Record<string, string> = { READY: "Sẵn sàng", MAINTENANCE: "Bảo trì", IN_USE: "Đang ở", CLEANING: "Đang dọn" };
const statusValues: Record<string, string> = Object.fromEntries(Object.entries(statusLabels).map(([value, label]) => [label, value]));
const roomTypeLabel = (value: string) => roomTypeLabels[value] ?? value;
const statusLabel = (value: string) => statusLabels[value] ?? value;
const money = (value: number) => formatVnd(value);
const formatRoomArea = (value: unknown) => {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? `${value} m²` : "Chưa cập nhật";
  }
  if (typeof value !== "string" || !value.trim()) return "Chưa cập nhật";
  const area = value.trim();
  if (/m(?:²|2)(?:\s|$)/i.test(area)) return area;
  const numericArea = Number(area.replace(",", "."));
  return Number.isFinite(numericArea) && numericArea > 0 ? `${numericArea} m²` : area;
};
type CreateRoomFormState = {
  roomNumber: string;
  roomType: string;
  building: string;
  floor: string;
  area: string;
  standardCapacity: string;
  maxExtraGuests: string;
  extraAdultFee: string;
  extraChildFee: string;
  bedType: string;
  bedConfigurations: Array<{ bedTypeId: number; quantity: number }>;
  description: string;
  amenities: string[];
  images: string[];
  defaultImage: string | null;
  status: string;
};

type RoomFormErrors = {
  roomNumber?: string;
  description?: string;
  building?: string;
  floor?: string;
  beds?: string;
  bedQuantities?: Record<number, string>;
  images?: string;
  form?: string;
};

const roomTypeDetails: Record<string, { area: string; beds: string; capacity: number; guestPolicy: string; price: number; description: string }> = {
  "Standard Room": { area: "25 m²", beds: "1 giường đơn (1m x 1,2m)", capacity: 1, guestPolicy: "Người lớn: 1 · Trẻ nhỏ dưới 11 tuổi: 1 · Em bé dưới 12 tháng: 1", price: 1000000, description: "Phòng tiêu chuẩn có giường ngủ, bàn làm việc, TV, điều hòa và phòng tắm riêng. Có thể trang bị thêm minibar và ấm đun nước." },
  "Deluxe Room": { area: "45 m²", beds: "1 giường King Size (1,8m x 2m)", capacity: 2, guestPolicy: "Người lớn: 2 · Trẻ nhỏ dưới 11 tuổi: 1 · Em bé dưới 12 tháng: 1", price: 2000000, description: "Phòng hạng sang rộng rãi với giường King Size, TV màn hình lớn, minibar, khu vực tiếp khách và phòng tắm cao cấp." },
  "Suite Room": { area: "60 m²", beds: "1 giường King Size + 1 giường đơn", capacity: 3, guestPolicy: "Người lớn: 3 · Trẻ nhỏ dưới 11 tuổi: 1 · Em bé dưới 12 tháng: 1", price: 2500000, description: "Phòng Suite cao cấp gồm phòng khách riêng, phòng ngủ, khu vực làm việc và phòng tắm hiện đại; phù hợp cho gia đình, khách VIP hoặc doanh nhân." },
  "Family Room": { area: "45 m²", beds: "1 giường King Size + 1 giường đơn", capacity: 4, guestPolicy: "Người lớn: 4 · Trẻ nhỏ dưới 11 tuổi: 2 · Em bé dưới 12 tháng: 1", price: 2200000, description: "Phòng gia đình rộng rãi, phù hợp cho nhóm khách hoặc gia đình." },
};
const normalizeText = (value: string) => value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
const roomTypeIdentity = (value: string) =>
  Object.entries(roomTypeValues).find(([label]) => normalizeText(label) === normalizeText(value))?.[1]
  ?? value.trim().toUpperCase();
const getApiErrorMessage = (error: unknown, fallback: string) => {
  const errorRecord = error && typeof error === "object" ? error as { data?: unknown; message?: unknown } : {};
  const responseData = errorRecord.data && typeof errorRecord.data === "object"
    ? errorRecord.data as { message?: unknown }
    : undefined;
  if (typeof errorRecord.data === "string") return errorRecord.data;
  if (typeof responseData?.message === "string") return responseData.message;
  if (typeof errorRecord.message === "string") return errorRecord.message;
  return fallback;
};
const roomFormDefaults = (roomType: string) => {
  const details = roomTypeDetails[roomType] ?? roomTypeDetails["Standard Room"];
  return {
    area: details.area.replace(/[^\d.,]/g, ""),
    standardCapacity: String(details.capacity),
    maxExtraGuests: "",
    extraAdultFee: "",
    extraChildFee: "",
    bedType: details.beds,
    bedConfigurations: [],
  };
};

const emptyCreateRoomForm: CreateRoomFormState = {
  roomNumber: "",
  roomType: "Standard Room",
  building: "",
  floor: "",
  ...roomFormDefaults("Standard Room"),
  description: "",
  amenities: [],
  images: [],
  defaultImage: null,
  status: "Sẵn sàng",
};
const emptyBuildingForm = { name: "" };
const emptyFloorForm = { name: "" };

export default function RoomWorkspace() {
  const { t, i18n } = useTranslation();
  const formatPricingMoney = (value: number) =>
    formatVnd(Number(value), i18n.resolvedLanguage ?? i18n.language);
  const location = useLocation();
  const dispatch = useAppDispatch();
  const { hotelId, hotelName, roles } = useAppSelector((state) => state.auth);
  const canManageRooms = hasBranchManagementRole(roles) || roles.includes("ROLE_SUPER_ADMIN");
  const canUpdateRoomStatus = canManageRooms || roles.includes("ROLE_EMPLOYEE");
  const canViewRoomStructure = canManageRooms || roles.includes("ROLE_EMPLOYEE");
  const { data: apiRoomTypes, isLoading: isRoomTypesLoading, isError: isRoomTypesError } = useGetRoomTypesQuery();
  const { data: apiBedTypes, isLoading: isBedTypesLoading, isError: isBedTypesError } = useGetAllBedTypesQuery();
  const { data: apiRoomStatuses, isLoading: isRoomStatusesLoading, isError: isRoomStatusesError } = useGetRoomStatusesQuery();
  const { data: apiAmenities, isLoading: isAmenitiesLoading, isError: isAmenitiesError } = useGetAllAmenitiesQuery();
  const [createRoom, { isLoading: isCreatingRoom }] = useCreateRoomMutation();
  const [updateRoomApi, { isLoading: isUpdatingRoom }] = useUpdateRoomMutation(); // Added updateRoomApi
  const [updateRoomStatusApi] = useUpdateRoomStatusMutation();
  const [createBuildingApi, { isLoading: isCreatingBuilding }] = useCreateBuildingMutation();
  const [updateBuildingApi, { isLoading: isUpdatingBuilding }] = useUpdateBuildingMutation();
  const [deleteBuildingApi] = useDeleteBuildingMutation();
  const [deletingBuildingId, setDeletingBuildingId] = useState<string | null>(null);
  const [createFloorApi, { isLoading: isCreatingFloor }] = useCreateFloorMutation();
  const [updateFloorApi, { isLoading: isUpdatingFloor }] = useUpdateFloorMutation();
  const [deleteFloorApi] = useDeleteFloorMutation();
  const [deletingFloor, setDeletingFloor] = useState<string | null>(null);
  const amenityCatalog = apiAmenities ?? [];
  const availableRoomTypes = useMemo(() => (apiRoomTypes ?? []).map((value) => roomTypeLabel(String(value))), [apiRoomTypes]);
  const availableRoomStatuses = useMemo(() => (apiRoomStatuses ?? []).map((value) => statusLabel(String(value))), [apiRoomStatuses]);
  const translateBed = (bed: string) => bed.startsWith("2 giường đơn") ? `${t("room.doubleSingleBeds")} (1m x 1.2m)` : bed.startsWith("1 giường đơn") ? `${t("room.singleBed")} (1m x 1.2m)` : bed.startsWith("1 giường King Size") ? `${t("room.kingBed")} (1.8m x 2m)` : bed;
  const requestedTab = new URLSearchParams(location.search).get("tab");
  const defaultRoomTab: "rooms" | "pricing" = canManageRooms && requestedTab === "pricing" ? "pricing" : "rooms";
  const [activeTab, setActiveTab] = useState<"rooms" | "buildings" | "floors" | "pricing">(defaultRoomTab);
  const [pricingMode, setPricingMode] = useState<"branch" | "event">("branch");
  const [editingPricingType, setEditingPricingType] = useState<string | null>(null);
  const { data: branchRoomPolicies = [], isLoading: isBranchPoliciesLoading, isError: isBranchPoliciesError, refetch: refetchBranchPolicies } = useGetBranchRoomPoliciesQuery(hotelId ? Number(hotelId) : undefined);

  const [updateBranchRoomPolicy, { isLoading: isUpdatingPolicy }] = useUpdateBranchRoomPolicyMutation();
  useEffect(() => {
    if (!hotelId || Number.isNaN(Number(hotelId))) return;

    return bindHotelSocketEvents({
      onRoomCreated: (payload) => {
        dispatch(baseApi.util.invalidateTags(["Room", "Booking"]));
        const event = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
        const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : {};
        const count = Number(data.count);
        toast({
          title: "Phòng mới được thêm",
          description: event.action === "IMPORTED" && Number.isFinite(count)
            ? `Đã nhập ${count} phòng.`
            : `Phòng ${String(data.roomNumber ?? "")} đã được thêm vào danh sách.`,
        });
      },
      onRoomUpdated: (payload) => {
        dispatch(baseApi.util.invalidateTags(["Room", "Booking"]));
        const event = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
        const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : {};
        const isCheckout = String(event.action ?? "").toUpperCase() === "CHECKOUT_COMPLETED";
        toast({
          title: isCheckout
            ? localizedText("Phòng vừa check-out", "Room checked out")
            : "Phòng được cập nhật",
          description: isCheckout
            ? localizedText(
              `Phòng ${String(data.roomNumber ?? "")} vừa check-out xong. Trạng thái phòng đã được cập nhật sang đang dọn dẹp trong mục dọn dẹp.`,
              `Room ${String(data.roomNumber ?? "")} has just checked out. Its status was updated to cleaning in housekeeping.`,
            )
            : `Thông tin phòng ${String(data.roomNumber ?? "")} đã được làm mới.`,
        });
      },
      onRoomPolicyUpdated: () => {
        dispatch(baseApi.util.invalidateTags(["Room", "Booking", "BranchRoomPolicy"]));
      },
      onBuildingChanged: () => {
        dispatch(baseApi.util.invalidateTags(["Building", "Floor", "Room"]));
      },
      onFloorChanged: () => {
        dispatch(baseApi.util.invalidateTags(["Floor", "Room"]));
      },
      onRoomImportProgress: (data) => {
        const progress = parseRoomSocketImportProgress(data, (key, options) => String(t(key, options)));
        const activeTaskId = activeRoomImportTaskIdRef.current;
        if (progress.completed) {
          const completedTaskId = progress.taskId || activeTaskId;
          if (!completedTaskId || !refreshedRoomImportTasksRef.current.has(completedTaskId)) {
            if (completedTaskId) refreshedRoomImportTasksRef.current.add(completedTaskId);
            dispatch(baseApi.util.invalidateTags(["Room", "Booking"]));
          }
        }
        if (!activeTaskId || (progress.taskId && progress.taskId !== activeTaskId)) return;
        setRoomSocketImportProgress(progress);
      },
    });
  }, [dispatch, hotelId, t]);
  useEffect(() => {
    setActiveTab((current) => (current === defaultRoomTab ? current : defaultRoomTab));
  }, [defaultRoomTab]);
  const [buildings, setBuildings] = useState<Building[]>(() => {
    if (typeof window === "undefined") return initialBuildings;
    const stored = window.localStorage.getItem("staywise-buildings");
    if (!stored) return initialBuildings;
    try {
      const saved = JSON.parse(stored) as Building[];
      return saved.length > 0 ? saved : initialBuildings;
    } catch {
      return initialBuildings;
    }
  });
  const [pricingSaveError, setPricingSaveError] = useState<string | null>(null);
  const [pricingDrafts, setPricingDrafts] = useState<Record<string, { price: string; extraAdultFee: string; extraChildFee: string; standardCapacity: string; maxExtraGuests: string }>>({});
  const [floors, setFloors] = useState<string[]>([]);
  const [selectedBuildingId, setSelectedBuildingId] = useState("");
  const { data: apiBuildings, isLoading: isBuildingsLoading, isError: isBuildingsError } = useGetBuildingsByCurrentHotelQuery();
  const { currentData: apiFloorsByBuilding, isLoading: isFloorsLoading, isFetching: isFloorsFetching, isError: isFloorsError } = useGetFloorsByBuildingIdQuery(selectedBuildingId, { skip: !selectedBuildingId });
  const [rooms, setRooms] = useState<Room[]>([]);
  const [query, setQuery] = useState("");
  const [building, setBuilding] = useState("Tất cả các tòa");
  const [floor, setFloor] = useState("Tất cả các tầng");
  const [roomType, setRoomType] = useState("Tất cả loại phòng");
  const [status, setStatus] = useState("Tất cả trạng thái");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);
  const [assignmentRoom, setAssignmentRoom] = useState<Room | null>(null);
  const [statusMenuRoom, setStatusMenuRoom] = useState<string | null>(null);
  const [galleryRoom, setGalleryRoom] = useState<Room | null>(null);
  const [galleryIndex, setGalleryIndex] = useState(0);
  const [showCreateRoom, setShowCreateRoom] = useState(false);
  const [editingRoomId, setEditingRoomId] = useState<string | null>(null);
  const [editingRoomDatabaseId, setEditingRoomDatabaseId] = useState<string | null>(null);
  const [showCreateBuilding, setShowCreateBuilding] = useState(false);
  const [editingBuildingId, setEditingBuildingId] = useState<string | null>(null);
  const [buildingQuery, setBuildingQuery] = useState("");
  const [importingRooms, setImportingRooms] = useState(false);
  const [roomImportUploadProgress, setRoomImportUploadProgress] = useState("");
  const [roomEntryMode, setRoomEntryMode] = useState<CatalogEntryMode>("manual");
  const [structureImportTarget, setStructureImportTarget] = useState<ImportTarget | null>(null);
  const [roomImportReport, setRoomImportReport] = useState<{
    processing: boolean;
    rows: RoomImportRowResult[];
    archiveError?: string;
  } | null>(null);
  const [roomSocketImportProgress, setRoomSocketImportProgress] = useState<RoomSocketImportProgress | null>(null);
  const [roomImportTaskId, setRoomImportTaskId] = useState("");
  const activeRoomImportTaskIdRef = useRef("");
  const finishedRoomImportTasksRef = useRef(new Set<string>());
  const refreshedRoomImportTasksRef = useRef(new Set<string>());
  useEffect(() => {
    if (!roomImportTaskId) return;
    const controller = new AbortController();
    let timer: number | undefined;

    const pollStatus = async () => {
      try {
        const status = await getRoomImportStatus(roomImportTaskId, controller.signal);
        if (controller.signal.aborted) return;
        const nextProgress = parseRoomSocketImportProgress({ ...status, taskId: status.taskId ?? roomImportTaskId }, (key, options) => String(t(key, options)));
        setRoomSocketImportProgress((current) => ({
          ...nextProgress,
          rows: nextProgress.rows.length > 0
            ? [
              ...(current?.rows ?? []).filter((row) => !nextProgress.rows.some((nextRow) => nextRow.rowNumber === row.rowNumber)),
              ...nextProgress.rows,
            ].sort((left, right) => left.rowNumber - right.rowNumber)
            : current?.rows ?? [],
        }));

        if (isRoomImportFinished(status)) {
          if (!finishedRoomImportTasksRef.current.has(roomImportTaskId)) {
            finishedRoomImportTasksRef.current.add(roomImportTaskId);
            if (!refreshedRoomImportTasksRef.current.has(roomImportTaskId)) {
              refreshedRoomImportTasksRef.current.add(roomImportTaskId);
              dispatch(baseApi.util.invalidateTags(["Room", "Booking"]));
            }
            const failed = ["FAILED", "ERROR"].includes(String(status.status ?? "").trim().toUpperCase());
            toast({
              variant: failed ? "destructive" : "success",
              title: failed ? t("room.importDialog.importFailedTitle") : t("room.importDialog.importCompletedTitle"),
              description: status.message || (failed ? t("room.importDialog.importFailedDescription") : t("room.importDialog.importUpdatedDescription")),
            });
          }
          return;
        }

        timer = window.setTimeout(() => void pollStatus(), 1500);
      } catch (error) {
        if (controller.signal.aborted) return;
        const message = getRoomImportErrorMessage(error);
        setRoomSocketImportProgress((current) => current
          ? { ...current, message: t("room.importDialog.retryingStatus", { message }) }
          : {
            taskId: roomImportTaskId,
            percent: null,
            message: t("room.importDialog.retryingStatus", { message }),
            completed: false,
            rows: [],
          });
        timer = window.setTimeout(() => void pollStatus(), 3000);
      }
    };

    void pollStatus();
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [dispatch, roomImportTaskId, t]);
  const [detailRoom, setDetailRoom] = useState<Room | null>(null);
  const [createRoomForm, setCreateRoomForm] = useState<CreateRoomFormState>(emptyCreateRoomForm);
  const [roomFormErrors, setRoomFormErrors] = useState<RoomFormErrors>({});
  const [roomImageFiles, setRoomImageFiles] = useState<File[]>([]);
  const [amenitySearch, setAmenitySearch] = useState("");
  const [buildingForm, setBuildingForm] = useState(emptyBuildingForm);
  const [buildingNameError, setBuildingNameError] = useState("");
  const [showCreateFloor, setShowCreateFloor] = useState(false);
  const [editingFloor, setEditingFloor] = useState<string | null>(null);
  const [editingFloorId, setEditingFloorId] = useState<string | null>(null);
  const [floorForm, setFloorForm] = useState(emptyFloorForm);
  const [floorNameError, setFloorNameError] = useState("");
  const floorNumberInput = floorForm.name.trim();
  const floorNumberValue = Number(floorNumberInput);
  const isFloorNumberValid = floorNumberInput !== ""
    && Number.isSafeInteger(floorNumberValue)
    && floorNumberValue >= 1;
  const selectedRoomTypeValue = roomTypeValues[createRoomForm.roomType] ?? createRoomForm.roomType;
  const { currentData: roomTypeDetail, isLoading: isRoomTypeDetailLoading, isError: isRoomTypeDetailError } = useGetRoomTypeDetailQuery(
    { hotelId: Number(hotelId), roomType: selectedRoomTypeValue },
    { skip: !hotelId || !createRoomForm.roomType },
  );
  const localizedRoomType = (value: string) => {
    const keys: Record<string, string> = {
      STANDARD: "calendar.standardRoom",
      DELUXE: "calendar.deluxeRoom",
      SUITE: "calendar.suiteRoom",
      FAMILY: "room.createForm.familyRoom",
    };
    const key = keys[roomTypeIdentity(value)];
    return key ? t(key) : value;
  };
  const localizedRoomStatus = (value: string) => {
    const status = statusValues[value] ?? value;
    const keys: Record<string, string> = {
      READY: "room.ready",
      CLEANING: "room.cleaning",
      IN_USE: "room.staying",
      MAINTENANCE: "room.maintenance",
    };
    const key = keys[status];
    return key ? t(key) : value;
  };
  const localizedBuildingName = (value: string) => localizeRoomNamePrefix(value, "toa", t("room.buildingPrefix"));
  const localizedBedTypeName = (value: string) => {
    const key = getRoomBedTypeTranslationKey(value);
    return key ? t(key) : value;
  };
  const localizedAmenityName = (value: string) => {
    const translationKey = getRoomAmenityTranslationKey(value);
    return translationKey ? t(translationKey) : value;
  };
  const localizedFloorName = (value: string) => {
    const floorNumber = value.replace(/^Tầng\s*/i, "");
    return floorNumber === value ? value : t("room.floorOption", { floor: floorNumber });
  };
  const getApiValue = (item: Record<string, unknown>, keys: string[]) => keys.map((key) => item[key]).find((value) => value !== undefined && value !== null && value !== "");
  const { data: apiFloorsByHotel = [], isLoading: isHotelFloorsLoading, isError: isHotelFloorsError } = useGetFloorsByHotelIdQuery();
  const getRoomAmenityNames = (item: Record<string, unknown>) => {
    const amenityKeys = ["amenities", "roomAmenities", "amenityList", "amenityResponses", "roomAmenityResponses", "services", "amenityIds", "amenityNames"];
    const nestedRoom = getApiValue(item, ["roomInfo", "roomDetails", "room"]);
    const nestedRoomRecord = nestedRoom && typeof nestedRoom === "object" ? nestedRoom as Record<string, unknown> : undefined;
    const rawAmenities = getApiValue(item, amenityKeys) ?? (nestedRoomRecord ? getApiValue(nestedRoomRecord, amenityKeys) : undefined);
    const entries = Array.isArray(rawAmenities)
      ? rawAmenities
      : typeof rawAmenities === "string"
        ? rawAmenities.split(/[;,|]/).map((name) => name.trim()).filter(Boolean)
        : rawAmenities == null ? [] : [rawAmenities];
    const resolveAmenityName = (value: string) => {
      const amenityName = value.trim();
      return apiAmenities?.find((option) => String(option.id) === amenityName || normalizeText(option.name) === normalizeText(amenityName))?.name ?? amenityName;
    };

    return entries.map((value) => {
      if (typeof value === "string") return resolveAmenityName(value);

      const amenity = (value && typeof value === "object" ? value : { id: value }) as Record<string, unknown>;
      const nestedAmenity = amenity.amenity ?? amenity.service;
      if (typeof nestedAmenity === "string" && nestedAmenity.trim()) return resolveAmenityName(nestedAmenity);
      const details: Record<string, unknown> = nestedAmenity && typeof nestedAmenity === "object" ? nestedAmenity as Record<string, unknown> : amenity;
      const name = details.name ?? details.amenityName ?? details.serviceName ?? details.title;
      if (name != null && String(name).trim()) return resolveAmenityName(String(name));

      const id = details.id ?? details.amenityId ?? details.serviceId ?? amenity.amenityId ?? amenity.serviceId;
      return id == null ? "" : resolveAmenityName(String(id));
    }).filter(Boolean);
  };
  const { data: apiRooms, error: roomsError, isLoading: isRoomsLoading, isFetching: isRoomsFetching, isError: isRoomsError, refetch: refetchRooms } = useGetRoomsByCurrentHotelQuery();
  const apiFloorOptions = useMemo(() => (apiFloorsByBuilding ?? []).map((item) => {
    const id = getApiValue(item, ["id", "floorId", "floorID"]);
    const floorNumber = getApiValue(item, ["floorNumber", "floorLevel", "number"]);
    const name = getApiValue(item, ["name", "floorName"]);
    const displayName = String(floorNumber ?? name ?? "");
    return { id: String(id ?? ""), name: displayName };
  }).filter((item) => item.id && item.name), [apiFloorsByBuilding]);
  const hotelFloorOptions = useMemo(() => apiFloorsByHotel.map((item) => {
    const id = getApiValue(item, ["id", "floorId", "floorID"]);
    const floorNumber = getApiValue(item, ["floorNumber", "floorLevel", "floorNo", "number"]);
    const name = getApiValue(item, ["name", "floorName"]);
    const displayName = String(floorNumber ?? name ?? "");
    const directBuildingId = getApiValue(item, ["buildingId", "buildingID", "towerId", "towerID"]);
    const buildingValue = getApiValue(item, ["building", "buildingInfo", "buildingResponse", "tower", "towerInfo"]);
    const buildingRecord = buildingValue && typeof buildingValue === "object" ? buildingValue as Record<string, unknown> : {};
    const nestedBuildingId = getApiValue(buildingRecord, ["id", "buildingId", "buildingID", "towerId", "towerID"]);
    const buildingName = getApiValue(item, ["buildingName", "towerName"]) ?? getApiValue(buildingRecord, ["name", "buildingName", "towerName"]);
    const buildingId = directBuildingId ?? nestedBuildingId ?? buildings.find((building) =>
      buildingName != null && normalizeText(building.name) === normalizeText(String(buildingName)),
    )?.id;
    return {
      id: String(id ?? ""),
      name: displayName,
      buildingId: String(buildingId ?? ""),
    };
  }).filter((item) => item.id && item.name), [apiFloorsByHotel, buildings]);
  const hotelFloorNames = useMemo(() => [...new Set(hotelFloorOptions.map((item) => item.name))], [hotelFloorOptions]);
  const buildingFloorCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    hotelFloorOptions.forEach((item) => {
      if (!item.buildingId) return;
      counts[item.buildingId] = (counts[item.buildingId] ?? 0) + 1;
    });
    return counts;
  }, [hotelFloorOptions]);
  const hotelFloorsForSelectedBuilding = useMemo(
    () => hotelFloorOptions.filter((item) => !selectedBuildingId || !item.buildingId || item.buildingId === selectedBuildingId),
    [hotelFloorOptions, selectedBuildingId],
  );
  const selectedBuildingFloorOptions = apiFloorsByBuilding !== undefined ? apiFloorOptions : hotelFloorsForSelectedBuilding;
  const defaultBuildingOption = (options: Building[]) =>
    options.find((item) =>
      normalizeText(item.name) === normalizeText("Tòa A")
      || item.id.trim().toLocaleUpperCase() === "A"
      || item.id.trim().toLocaleUpperCase().endsWith("_TOA_A"),
    ) ?? options[0];
  const defaultFloorOption = (options: Array<{ id: string; name: string }>) =>
    options.find((item) => Number(item.name.replace(/[^\d-]/g, "")) === 1) ?? options[0];
  const roomImportOptions = useMemo<RoomImportOptions>(() => ({
    roomTypes: Object.keys(roomTypeLabels),
    statuses: [...new Set((availableRoomStatuses.length > 0 ? availableRoomStatuses : statuses).map((value) => value.trim()).filter(Boolean))],
    amenities: [...new Map(amenityCatalog
      .filter((item) => Number.isInteger(item.id) && item.name.trim())
      .map((item) => [String(item.id), { id: String(item.id), name: item.name.trim() }])).values()],
    bedTypes: [...new Map((apiBedTypes ?? [])
      .filter((item) => Number.isInteger(item.id) && item.name?.trim())
      .map((item) => [item.id!, { id: item.id!, name: item.name!.trim() }])).values()],
    buildings: [...new Map(buildings.filter((item) => item.id && item.name.trim()).map((item) => [normalizeText(item.name), item])).values()],
    floors: [...new Map(hotelFloorOptions
      .filter((item) => buildings.some((building) => building.id === item.buildingId))
      .map((item) => [`${item.buildingId}:${normalizeText(item.name)}`, item])).values()],
    language: i18n.resolvedLanguage?.startsWith("en") ? "en" : "vi",
  }), [availableRoomTypes, availableRoomStatuses, amenityCatalog, apiBedTypes, buildings, hotelFloorOptions, i18n.resolvedLanguage]);
  const selectedBuildingName = buildings.find((item) => item.id === createRoomForm.building)?.name ?? t("room.createForm.notSelected");
  const selectedFloorName = selectedBuildingFloorOptions.find((item) => item.id === createRoomForm.floor)?.name;
  const selectedFloorLabel = selectedFloorName
    ? localizedFloorName(selectedFloorName.startsWith("Tầng") ? selectedFloorName : t("room.floorOption", { floor: selectedFloorName }))
    : t("room.createForm.notSelected");
  useEffect(() => {
    console.log("[RoomWorkspace] rooms by current hotel", { rooms: apiRooms, error: roomsError, isLoading: isRoomsLoading, isFetching: isRoomsFetching, isError: isRoomsError });
  }, [apiRooms, roomsError, isRoomsLoading, isRoomsFetching, isRoomsError]);
  useEffect(() => {
    if (!apiRooms) return;

    const nextRooms: Room[] = apiRooms.map((item, index) => {
      const roomType = roomTypeLabel(String(getApiValue(item, ["roomType", "roomName", "type", "name"]) ?? "STANDARD"));
      const details = roomTypeDetails[roomType] ?? roomTypeDetails["Standard Room"];
      const roomId = String(getApiValue(item, ["roomNumber", "roomCode", "code", "id"]) ?? `room-${index + 1}`);
      const databaseIdValue = getApiValue(item, ["id", "roomId"]);
      const databaseId = databaseIdValue == null ? undefined : String(databaseIdValue);
      const floorId = getApiValue(item, ["floorId", "floorID"]);
      const floorNumber = getApiValue(item, ["floorNumber", "floorLevel"]);
      const roomBuildingValue = getApiValue(item, ["building", "buildingInfo", "buildingResponse", "tower", "towerInfo"]);
      const roomBuildingRecord = roomBuildingValue && typeof roomBuildingValue === "object"
        ? roomBuildingValue as Record<string, unknown>
        : {};
      const roomBuildingId = getApiValue(item, ["buildingId", "buildingID", "towerId", "towerID"])
        ?? getApiValue(roomBuildingRecord, ["id", "buildingId", "buildingID", "towerId", "towerID"]);
      const buildingName = String(
        getApiValue(item, ["nameBuilding", "buildingName", "towerName"])
        ?? getApiValue(roomBuildingRecord, ["name", "buildingName", "towerName"])
        ?? "",
      ).trim();
      const buildingId = roomBuildingId != null
        ? String(roomBuildingId)
        : hotelFloorOptions.find((floorOption) => floorOption.id === String(floorId ?? ""))?.buildingId
          ?? buildings.find((building) => buildingName && normalizeText(building.name) === normalizeText(buildingName))?.id;
      const avatarValue = getApiValue(item, ["avatarUrl", "imageUrls", "images"]);
      const avatarUrls = Array.isArray(avatarValue)
        ? avatarValue.map((image, imageIndex) => {
          if (typeof image === "string") return { url: image, isDefault: false, imageIndex };
          const imageRecord = image as Record<string, unknown>;
          return { url: String(imageRecord.url ?? ""), isDefault: imageRecord.isDefault === true, imageIndex };
        }).filter((image) => image.url).sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || left.imageIndex - right.imageIndex)
        : [];
      const defaultImageUrl = getApiValue(item, ["defaultImageUrl", "imageUrl"]);
      const images = [
        ...(typeof defaultImageUrl === "string" ? [defaultImageUrl] : []),
        ...avatarUrls.map((image) => image.url),
      ].filter((image, imageIndex, values) => values.indexOf(image) === imageIndex);
      const services = getRoomAmenityNames(item);
      const rawBeds = getApiValue(item, ["beds", "bedTypes"]);
      const bedItems = Array.isArray(rawBeds) ? rawBeds : rawBeds && typeof rawBeds === "object" ? [rawBeds] : [];
      const bedConfigurations = deduplicateRoomBedConfigurations(bedItems
        .map((bed) => parseRoomBedConfiguration(bed, apiBedTypes ?? []))
        .filter((bed): bed is RoomBedConfiguration => bed !== null)
        .map((bed) => ({
          ...bed,
          name: bed.name ?? apiBedTypes?.find((bedType) => Number(bedType.id) === bed.bedTypeId)?.name,
        })));
      const bedNames = bedConfigurations.map((bed) => {
        const name = bed.name ?? `Loại giường #${bed.bedTypeId}`;
        return `${name} × ${bed.quantity}`;
      });
      const bedCapacity = bedItems.reduce((total, bed) => {
        const bedRecord = bed as Record<string, unknown>;
        const capacity = Number(bedRecord.capacity ?? 0);
        const quantity = Number(bedRecord.quantity ?? 1);
        return total + (Number.isFinite(capacity) ? capacity : 0) * (Number.isFinite(quantity) ? quantity : 1);
      }, 0);
      const status = statusLabel(String(getApiValue(item, ["roomStatus", "status"]) ?? "READY"));
      const standardCapacity = Number(getApiValue(item, ["standardCapacity", "capacity", "maxGuests", "guestCapacity"]) ?? details.capacity);
      const maxExtraGuests = Number(getApiValue(item, ["maxExtraGuests"]) ?? 0);
      const extraAdultFee = Number(getApiValue(item, ["extraAdultFee"]) ?? 0);
      const extraChildFee = Number(getApiValue(item, ["extraChildFee"]) ?? 0);
      const price = Number(getApiValue(item, ["totalPrice", "basePrice", "price"]) ?? details.price);

      return {
        id: roomId,
        databaseId,
        buildingName: buildingName || undefined,
        buildingId, // Added buildingId to the object being returned
        floorId: floorId == null ? undefined : String(floorId), // Ensured floorId is correctly formatted
        name: roomType,
        images,
        floor: String(floorNumber ?? ""),
        size: formatRoomArea(getApiValue(item, ["area", "roomArea", "roomSize", "room_area", "squareMeters", "size", "acreage"])),
        beds: bedNames.join(" · ") || String(getApiValue(item, ["bedType", "bedTypeName"]) ?? "Chưa cập nhật loại giường"),
        bedConfigurations,
        capacity: Number.isFinite(standardCapacity) ? standardCapacity : details.capacity,
        standardCapacity: Number.isFinite(standardCapacity) ? standardCapacity : details.capacity,
        maxExtraGuests: Number.isFinite(maxExtraGuests) ? maxExtraGuests : 0,
        extraAdultFee: Number.isFinite(extraAdultFee) ? extraAdultFee : 0,
        extraChildFee: Number.isFinite(extraChildFee) ? extraChildFee : 0,
        guestPolicy: String(getApiValue(item, ["guestPolicy", "policy"]) ?? `Tiêu chuẩn ${standardCapacity} người · Ghép thêm tối đa ${maxExtraGuests} người`),
        price: Number.isFinite(price) ? price : details.price,
        status,
        cleaner: "",
        services,
      };
    });

    setRooms((current) => {
      const refreshedRooms = nextRooms.map((room) => {
        const previous = current.find((item) => item.id === room.id);
        return previous ? { ...room, cleaner: previous.cleaner } : room;
      });
      return refreshedRooms;
    });
  }, [apiRooms, apiAmenities, apiBedTypes, hotelFloorOptions]);
  useEffect(() => {
    if (!apiBuildings) return;
    const nextBuildings = apiBuildings.map((item) => {
      const id = getApiValue(item, ["id", "buildingId", "buildingID"]);
      const name = getApiValue(item, ["name", "buildingName", "buildingCode", "code"]);
      return { id: String(id ?? ""), name: String(name ?? id ?? "Tòa nhà") };
    }).filter((item) => item.id);

    setBuildings((current) => (current.length === nextBuildings.length && current.every((building, index) => building.id === nextBuildings[index]?.id && building.name === nextBuildings[index]?.name) ? current : nextBuildings));
    setSelectedBuildingId((current) => {
      const nextSelected = nextBuildings.some((item) => item.id === current)
        ? current
        : (defaultBuildingOption(nextBuildings)?.id ?? "");
      return nextSelected === current ? current : nextSelected;
    });
    setCreateRoomForm((current) => {
      const nextBuilding = nextBuildings.some((item) => item.id === current.building)
        ? current.building
        : (defaultBuildingOption(nextBuildings)?.id ?? "");
      return nextBuilding === current.building ? current : { ...current, building: nextBuilding };
    });
  }, [apiBuildings]);
  useEffect(() => {
    const nextFloors = selectedBuildingFloorOptions.map((item) => item.name);

    setFloors((current) => (current.length === nextFloors.length && current.every((floorName, index) => floorName === nextFloors[index]) ? current : nextFloors));
    setCreateRoomForm((current) => {
      const nextFloor = selectedBuildingFloorOptions.some((item) => item.id === current.floor)
        ? current.floor
        : (defaultFloorOption(selectedBuildingFloorOptions)?.id ?? "");
      return nextFloor === current.floor ? current : { ...current, floor: nextFloor };
    });
  }, [selectedBuildingFloorOptions]);
  useEffect(() => {
    setCreateRoomForm((current) => {
      const nextRoomType = availableRoomTypes.some((type) => String(type) === current.roomType) ? current.roomType : (availableRoomTypes[0] ?? current.roomType);
      const nextStatus = availableRoomStatuses.some((status) => String(status) === current.status) ? current.status : (availableRoomStatuses[0] ?? current.status);
      return nextRoomType === current.roomType && nextStatus === current.status ? current : { ...current, roomType: nextRoomType, status: nextStatus };
    });
  }, [apiRoomTypes, apiRoomStatuses, availableRoomTypes, availableRoomStatuses]);
  useEffect(() => {
    if (editingRoomId !== null) return;

    const getDetailValue = (keys: string[]) => keys.map((key) => roomTypeDetail?.[key]).find((value) => value !== undefined && value !== null && value !== "");
    const rawBeds = getDetailValue(["beds", "bedTypes", "roomBeds"]);
    const bedItems = Array.isArray(rawBeds) ? rawBeds : rawBeds && typeof rawBeds === "object" ? [rawBeds] : [];
    const bedConfigurations = deduplicateRoomBedConfigurations(bedItems
      .map((bed) => parseRoomBedConfiguration(bed, apiBedTypes ?? []))
      .filter((bed): bed is RoomBedConfiguration => bed !== null)
      .map((bed) => ({
        ...bed,
        name: bed.name ?? apiBedTypes?.find((bedType) => Number(bedType.id) === bed.bedTypeId)?.name,
      })));
    const bedNames = bedConfigurations.map((bed) => `${bed.name ?? `Loại giường #${bed.bedTypeId}`} × ${bed.quantity}`);
    const standardCapacity = getDetailValue(["standardCapacity", "standardAdults", "capacity", "maxAdults", "adults", "adultCapacity", "numberOfAdults"]);
    const roomTypePolicy = branchRoomPolicies.find((policy) => {
      const policyRoomType = getApiValue(policy, ["roomType", "roomTypeName", "type", "name"]);
      return policyRoomType != null
        && roomTypeIdentity(String(policyRoomType)) === roomTypeIdentity(createRoomForm.roomType);
    });
    const policyStandardCapacity = getApiValue(roomTypePolicy ?? {}, ["standardCapacity", "standard_capacity", "capacity", "maxCapacity", "maxAdults"]);
    const policyMaxExtraGuests = getApiValue(roomTypePolicy ?? {}, ["maxExtraGuests", "maxExtraGuest", "max_extra_guests", "extraGuestCapacity"]);
    const maxExtraGuests = policyMaxExtraGuests
      ?? getDetailValue(["maxExtraGuests", "maxExtraGuest", "extraGuestCapacity"]);
    const extraAdultFee = getApiValue(roomTypePolicy ?? {}, ["extraAdultFee", "extra_adult_fee", "adultSurcharge"])
      ?? getDetailValue(["extraAdultFee"]);
    const extraChildFee = getApiValue(roomTypePolicy ?? {}, ["extraChildFee", "extra_child_fee", "childSurcharge"])
      ?? getDetailValue(["extraChildFee"]);

    setCreateRoomForm((current) => {
      const nextStandardCapacity = policyStandardCapacity !== undefined
        ? String(policyStandardCapacity)
        : standardCapacity !== undefined ? String(standardCapacity) : current.standardCapacity;
      const nextMaxExtraGuests = maxExtraGuests !== undefined ? String(maxExtraGuests) : current.maxExtraGuests;
      const nextExtraAdultFee = extraAdultFee !== undefined ? String(extraAdultFee) : current.extraAdultFee;
      const nextExtraChildFee = extraChildFee !== undefined ? String(extraChildFee) : current.extraChildFee;
      const nextBedType = bedNames.length > 0 ? bedNames.join(" · ") : current.bedType;
      const nextBedConfigurations = bedConfigurations.map(({ bedTypeId, quantity }) => ({ bedTypeId, quantity }));

      if (current.standardCapacity === nextStandardCapacity && current.maxExtraGuests === nextMaxExtraGuests && current.extraAdultFee === nextExtraAdultFee && current.extraChildFee === nextExtraChildFee && current.bedType === nextBedType && current.bedConfigurations.length > 0) {
        return current;
      }

      return { ...current, standardCapacity: nextStandardCapacity, maxExtraGuests: nextMaxExtraGuests, extraAdultFee: nextExtraAdultFee, extraChildFee: nextExtraChildFee, bedType: nextBedType, bedConfigurations: current.bedConfigurations.length > 0 ? current.bedConfigurations : nextBedConfigurations };
    });
  }, [roomTypeDetail, branchRoomPolicies, createRoomForm.roomType, editingRoomId, apiBedTypes]);
  const isAnyModalOpen = showCreateRoom || Boolean(detailRoom) || Boolean(galleryRoom) || Boolean(assignmentRoom);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    const previousBodyOverscroll = document.body.style.overscrollBehaviorY;

    if (isAnyModalOpen) {
      document.body.style.overflow = "hidden";
      document.documentElement.style.overflow = "hidden";
      document.body.style.overscrollBehaviorY = "none";
      return () => {
        document.body.style.overflow = previousBodyOverflow;
        document.documentElement.style.overflow = previousHtmlOverflow;
        document.body.style.overscrollBehaviorY = previousBodyOverscroll;
      };
    }

    document.body.style.overflow = previousBodyOverflow;
    document.documentElement.style.overflow = previousHtmlOverflow;
    document.body.style.overscrollBehaviorY = previousBodyOverscroll;

    return undefined;
  }, [isAnyModalOpen]);
  const filtered = useMemo(() => rooms
    .filter((room) => `${room.id} ${room.name}`.toLowerCase().includes(query.toLowerCase()))
    .filter((room) => building === "Tất cả các tòa" || room.buildingId === building)
    .filter((room) => floor === "Tất cả các tầng" || room.floor === floor)
    .filter((room) => roomType === "Tất cả loại phòng" || room.name === roomType)
    .filter((room) => status === "Tất cả trạng thái" || room.status === status), [rooms, query, building, floor, roomType, status]);
  const roomTypePricing = useMemo(() => {
    const pricingMap = new Map<string, { roomType: string; policyId?: string; price: number; extraAdultFee: number; extraChildFee: number; standardCapacity: number; maxExtraGuests: number; area?: number; capacity?: number; count: number }>();
    rooms.forEach((room) => {
      const existing = pricingMap.get(room.name) ?? {
        roomType: room.name,
        price: room.price,
        extraAdultFee: room.extraAdultFee,
        extraChildFee: room.extraChildFee,
        standardCapacity: room.standardCapacity,
        maxExtraGuests: room.maxExtraGuests,
        area: undefined,
        capacity: room.standardCapacity,
        count: 0,
      };
      pricingMap.set(room.name, {
        ...existing,
        price: room.price || existing.price,
        extraAdultFee: room.extraAdultFee || existing.extraAdultFee,
        extraChildFee: room.extraChildFee || existing.extraChildFee,
        standardCapacity: room.standardCapacity || existing.standardCapacity,
        maxExtraGuests: room.maxExtraGuests || existing.maxExtraGuests,
        capacity: room.standardCapacity || existing.capacity || room.standardCapacity,
        count: existing.count + 1,
      });
    });
    branchRoomPolicies.forEach((policy) => {
      const rawRoomType = getApiValue(policy, ["roomType", "roomTypeName", "type", "name"]);
      const roomType = roomTypeLabel(String(rawRoomType ?? ""));
      if (!roomType) return;

      const existing = pricingMap.get(roomType);
      const policyId = getApiValue(policy, ["id", "policyId", "branchRoomPolicyId", "branchRoomPolicyID"]);
      const policyNumber = (keys: string[], fallback: number) => {
        const value = getApiValue(policy, keys);
        const parsed = Number(value);
        return value !== undefined && Number.isFinite(parsed) ? parsed : fallback;
      };

      pricingMap.set(roomType, {
        roomType,
        policyId: policyId == null ? existing?.policyId : String(policyId),
        price: policyNumber(["basePrice", "base_price", "price", "roomPrice", "pricePerNight", "listedPrice"], existing?.price ?? 0),
        extraAdultFee: policyNumber(["extraAdultFee", "extra_adult_fee", "adultSurcharge"], existing?.extraAdultFee ?? 0),
        extraChildFee: policyNumber(["extraChildFee", "extra_child_fee", "childSurcharge"], existing?.extraChildFee ?? 0),
        standardCapacity: policyNumber(["standardCapacity", "standard_capacity", "capacity", "maxAdults"], existing?.standardCapacity ?? 1),
        maxExtraGuests: policyNumber(["maxExtraGuests", "max_extra_guests", "extraGuestCapacity"], existing?.maxExtraGuests ?? 0),
        area: policyNumber(["area", "roomArea", "squareMeters", "size"], existing?.area ?? 0),
        capacity: policyNumber(["maxCapacity", "capacity", "maxAdults", "standardCapacity"], existing?.capacity ?? 0),
        count: existing?.count ?? rooms.filter((room) => room.name === roomType).length,
      });
    });
    return Array.from(pricingMap.values()).sort((left, right) => left.roomType.localeCompare(right.roomType));
  }, [rooms, branchRoomPolicies]);
  const selectedRoomTypePolicy = branchRoomPolicies.find((policy) => {
    const policyRoomType = getApiValue(policy, ["roomType", "roomTypeName", "type", "name"]);
    return policyRoomType != null
      && roomTypeIdentity(String(policyRoomType)) === roomTypeIdentity(createRoomForm.roomType);
  });
  const standardRoomPrice = Number(
    getApiValue(selectedRoomTypePolicy ?? {}, ["basePrice", "base_price", "price", "roomPrice", "pricePerNight", "listedPrice"]) ??
    getApiValue(roomTypeDetail ?? {}, ["basePrice", "base_price", "price", "roomPrice", "pricePerNight", "listedPrice"]) ??
    roomTypeDetails[createRoomForm.roomType]?.price ??
    roomTypeDetails["Standard Room"].price
  );
  const officialRoomPrice = standardRoomPrice;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedRooms = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  useEffect(() => {
    setPage(1);
  }, [query, building, floor, roomType, status, pageSize]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  useEffect(() => {
    const nextDrafts: Record<string, { price: string; extraAdultFee: string; extraChildFee: string; standardCapacity: string; maxExtraGuests: string }> = {};
    roomTypePricing.forEach((entry) => {
      nextDrafts[entry.roomType] = {
        price: String(entry.price),
        extraAdultFee: String(entry.extraAdultFee),
        extraChildFee: String(entry.extraChildFee),
        standardCapacity: String(entry.standardCapacity),
        maxExtraGuests: String(entry.maxExtraGuests),
      };
    });

    setPricingDrafts((current) => {
      const hasDifferentEntry = Object.keys(nextDrafts).some((roomType) => {
        const nextDraft = nextDrafts[roomType];
        const currentDraft = current[roomType];
        return !currentDraft || currentDraft.price !== nextDraft.price || currentDraft.extraAdultFee !== nextDraft.extraAdultFee || currentDraft.extraChildFee !== nextDraft.extraChildFee || currentDraft.standardCapacity !== nextDraft.standardCapacity || currentDraft.maxExtraGuests !== nextDraft.maxExtraGuests;
      });

      const hasRemovedEntry = Object.keys(current).some((roomType) => !(roomType in nextDrafts));
      if (!hasDifferentEntry && !hasRemovedEntry) return current;
      return { ...current, ...nextDrafts };
    });
  }, [roomTypePricing]);

  const filteredAmenityOptions = useMemo(() => {
    const normalizedQuery = normalizeText(amenitySearch);

    return (apiAmenities ?? []).filter((amenity) => !normalizedQuery || normalizeText(amenity.name).includes(normalizedQuery));
  }, [apiAmenities, amenitySearch]);
  const filteredBuildings = useMemo(() => {
    const normalizedQuery = normalizeText(buildingQuery);
    return buildings.filter((item) => normalizeText(`${item.name} ${item.id}`).includes(normalizedQuery));
  }, [buildings, buildingQuery]);
  const updateRoom = async (id: string, changes: Partial<Room>): Promise<void> => {
    const room = rooms.find((item) => item.id === id);
    const status = changes.status;
    if (!room || !status) return;
    if (!room.databaseId) {
      toast({ variant: "destructive", title: "Không thể cập nhật trạng thái", description: "Không tìm thấy mã phòng trên máy chủ." });
      return;
    }
    try {
      await updateRoomStatusApi({ roomId: room.databaseId, roomStatus: statusValues[status] ?? status }).unwrap();
      setRooms((current) => current.map((item) => item.id === id
        ? { ...item, status, cleaner: status === "Sẵn sàng" ? "" : item.cleaner }
        : item));
      dispatch(baseApi.util.invalidateTags(["Room", "Booking"]));
    } catch (error) {
      const errorRecord = error && typeof error === "object" ? error as { data?: unknown; message?: unknown } : {};
      const responseData = errorRecord.data && typeof errorRecord.data === "object" ? errorRecord.data as { message?: unknown } : undefined;
      const message = typeof responseData?.message === "string"
        ? responseData.message
        : typeof errorRecord.message === "string"
          ? errorRecord.message
          : "Vui lòng thử lại.";
      toast({ variant: "destructive", title: "Không thể cập nhật trạng thái phòng", description: message });
    }
  };
  const closeCreateRoomModal = () => {
    setShowCreateRoom(false);
    setRoomEntryMode("manual");
    setEditingRoomId(null);
    setEditingRoomDatabaseId(null);
    setCreateRoomForm(emptyCreateRoomForm);
    setRoomFormErrors({});
    setAmenitySearch("");
    setRoomImageFiles([]);
  };
  const resetCreateRoomForm = () => {
    createRoomForm.images.forEach((image) => {
      if (image.startsWith("blob:")) URL.revokeObjectURL(image);
    });
    const building = defaultBuildingOption(buildings);
    const floorsForBuilding = hotelFloorOptions.filter((item) => item.buildingId === building?.id);
    const floor = defaultFloorOption(floorsForBuilding);
    const standardRoomType = availableRoomTypes.find((item) => roomTypeIdentity(item) === "STANDARD")
      ?? availableRoomTypes[0]
      ?? "Standard Room";
    const standardPolicy = branchRoomPolicies.find((policy) => {
      const policyRoomType = getApiValue(policy, ["roomType", "roomTypeName", "type", "name"]);
      return policyRoomType != null
        && roomTypeIdentity(String(policyRoomType)) === roomTypeIdentity(standardRoomType);
    });

    setSelectedBuildingId(building?.id ?? "");
    setEditingRoomId(null);
    setEditingRoomDatabaseId(null);
    setCreateRoomForm({
      ...emptyCreateRoomForm,
      roomType: standardRoomType,
      ...roomFormDefaults(standardRoomType),
      standardCapacity: String(getApiValue(standardPolicy ?? {}, ["standardCapacity", "standard_capacity", "capacity", "maxCapacity", "maxAdults"]) ?? roomFormDefaults(standardRoomType).standardCapacity),
      maxExtraGuests: String(getApiValue(standardPolicy ?? {}, ["maxExtraGuests", "maxExtraGuest", "max_extra_guests", "extraGuestCapacity"]) ?? ""),
      extraAdultFee: String(getApiValue(standardPolicy ?? {}, ["extraAdultFee", "extra_adult_fee", "adultSurcharge"]) ?? ""),
      extraChildFee: String(getApiValue(standardPolicy ?? {}, ["extraChildFee", "extra_child_fee", "childSurcharge"]) ?? ""),
      building: building?.id ?? "",
      floor: floor?.id ?? "",
    });
    setRoomFormErrors({});
    setAmenitySearch("");
    setRoomImageFiles([]);
  };
  const openCreateRoomModal = () => {
    resetCreateRoomForm();
    setRoomEntryMode("manual");
    setShowCreateRoom(true);
  };
  const handlePricingDraftChange = (roomType: string, field: "price" | "extraAdultFee" | "extraChildFee" | "standardCapacity" | "maxExtraGuests", value: string) => {
    setPricingDrafts((current) => ({
      ...current,
      [roomType]: {
        price: current[roomType]?.price ?? "0",
        extraAdultFee: current[roomType]?.extraAdultFee ?? "0",
        extraChildFee: current[roomType]?.extraChildFee ?? "0",
        standardCapacity: current[roomType]?.standardCapacity ?? "1",
        maxExtraGuests: current[roomType]?.maxExtraGuests ?? "0",
        [field]: value,
      },
    }));
  };
  const saveRoomTypePricing = async (roomType: string) => {
    const draft = pricingDrafts[roomType];
    const entry = roomTypePricing.find((item) => item.roomType === roomType);
    if (!draft || !entry?.policyId) return false;
    const nextPrice = Number(draft.price) || 0;
    const nextExtraAdultFee = Number(draft.extraAdultFee) || 0;
    const nextExtraChildFee = Number(draft.extraChildFee) || 0;
    const nextStandardCapacity = Number(draft.standardCapacity) || 1;
    const nextMaxExtraGuests = Number(draft.maxExtraGuests) || 0;

    setPricingSaveError(null);
    try {
      await updateBranchRoomPolicy({
        policyId: entry.policyId,
        request: {
          basePrice: nextPrice,
          extraAdultFee: nextExtraAdultFee,
          extraChildFee: nextExtraChildFee,
          standardCapacity: nextStandardCapacity,
          maxExtraGuests: nextMaxExtraGuests,
        },
      }).unwrap();
      setRooms((current) => current.map((room) => room.name === roomType ? {
        ...room,
        price: nextPrice,
        extraAdultFee: nextExtraAdultFee,
        extraChildFee: nextExtraChildFee,
        standardCapacity: nextStandardCapacity,
        maxExtraGuests: nextMaxExtraGuests,
        capacity: nextStandardCapacity,
        guestPolicy: `Tiêu chuẩn ${nextStandardCapacity} người · Ghép thêm tối đa ${nextMaxExtraGuests} người`,
      } : room));
      toast({
        variant: "success",
        title: t("room.pricingConfig.updateSuccess"),
        description: t("room.pricingConfig.updateSuccessDescription", { roomType: localizedRoomType(roomType) }),
      });
      return true;
    } catch {
      setPricingSaveError(t("room.pricingConfig.updateError"));
      return false;
    }
  };
  const openEditRoomModal = (room: Room) => {
    const details = roomFormDefaults(room.name);
    const area = room.size.match(/[\d.,]+/)?.[0] ?? details.area;
    const floorOption = hotelFloorOptions.find((item) => item.id === room.floorId || item.name === room.floor); // Added floorOption
    const buildingId = room.buildingId ?? floorOption?.buildingId ?? selectedBuildingId; // Corrected buildingId assignment
    const floorId = room.floorId ?? floorOption?.id ?? ""; // Corrected floorId assignment
    if (buildingId) setSelectedBuildingId(buildingId); // Set selectedBuildingId if buildingId is available
    setEditingRoomId(room.id);
    setEditingRoomDatabaseId(room.databaseId ?? null);
    setRoomImageFiles([]);
    setCreateRoomForm({ roomNumber: /^\d+$/.test(room.id) ? room.id : "", roomType: room.name, building: buildingId, floor: floorId, area, standardCapacity: String(room.standardCapacity || room.capacity), maxExtraGuests: String(room.maxExtraGuests), extraAdultFee: String(room.extraAdultFee || ""), extraChildFee: String(room.extraChildFee || ""), bedType: room.beds || roomTypeDetails[room.name]?.beds || "1 giường đơn (1m x 1,2m)", bedConfigurations: (room.bedConfigurations ?? []).map(({ bedTypeId, quantity }) => ({ bedTypeId, quantity })), description: room.description ?? "", amenities: room.services, images: room.images, defaultImage: room.images[0] ?? null, status: room.status || "Sẵn sàng" }); // Updated to use buildingId and floorId
    setShowCreateRoom(true);
  };
  const openCreateBuildingModal = () => {
    setEditingBuildingId(null);
    setBuildingForm(emptyBuildingForm);
    setBuildingNameError("");
    setShowCreateBuilding(true);
  };
  const openEditBuildingModal = (building: Building) => {
    setEditingBuildingId(building.id);
    setBuildingForm({ name: building.name });
    setBuildingNameError("");
    setShowCreateBuilding(true);
  };
  const closeCreateBuildingModal = () => {
    setShowCreateBuilding(false);
    setEditingBuildingId(null);
    setBuildingForm(emptyBuildingForm);
    setBuildingNameError("");
  };
  const saveBuilding = async () => {
    const name = buildingForm.name.trim();
    if (!name) {
      setBuildingNameError(localizedText("Vui lòng nhập tên tòa nhà.", "Enter a building name."));
      return;
    }
    setBuildingNameError("");
    if (editingBuildingId) {
      try {
        await updateBuildingApi({ buildingId: editingBuildingId, body: { name } }).unwrap();
        toast({
          variant: "success",
          title: "Cập nhật tòa nhà thành công",
          description: `Đã cập nhật tên thành ${name}.`,
        });
      } catch (error) {
        toast({
          variant: "destructive",
          title: "Không thể cập nhật tòa nhà",
          description: getApiErrorMessage(error, "Vui lòng thử lại."),
        });
        return;
      }
      closeCreateBuildingModal();
      return;
    }

    try {
      await createBuildingApi({ name }).unwrap();
      toast({
        variant: "success",
        title: "Tạo tòa nhà thành công",
        description: `Đã thêm ${name} vào khách sạn.`,
      });
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Không thể tạo tòa nhà",
        description: getApiErrorMessage(error, "Vui lòng thử lại."),
      });
      return;
    }
    closeCreateBuildingModal();
  };
  const openCreateFloorModal = () => {
    if (!selectedBuildingId) {
      toast({
        variant: "destructive",
        title: "Chưa chọn tòa nhà",
        description: "Hãy tạo hoặc chọn một tòa nhà trước khi thêm tầng.",
      });
      return;
    }
    setEditingFloor(null);
    setFloorForm(emptyFloorForm);
    setFloorNameError("");
    setShowCreateFloor(true);
  };
  const openEditFloorModal = (floor: string) => {
    const floorId = apiFloorOptions.find((option) => option.name === floor)?.id;
    if (!floorId) {
      toast({
        variant: "destructive",
        title: "Không thể sửa tầng",
        description: "Không tìm thấy ID tầng từ máy chủ. Vui lòng tải lại danh sách.",
      });
      return;
    }
    setEditingFloor(floor);
    setEditingFloorId(floorId);
    setFloorForm({ name: floor });
    setFloorNameError("");
    setShowCreateFloor(true);
  };
  const closeCreateFloorModal = () => {
    setShowCreateFloor(false);
    setEditingFloor(null);
    setEditingFloorId(null);
    setFloorForm(emptyFloorForm);
    setFloorNameError("");
  };
  const saveFloor = async () => {
    const name = floorForm.name.trim();
    if (!name) {
      setFloorNameError(localizedText("Vui lòng nhập số tầng.", "Enter a floor number."));
      return;
    }
    if (!editingFloor && floors.includes(name)) {
      setFloorNameError(localizedText("Tầng này đã tồn tại trong tòa nhà.", "This floor already exists in the building."));
      return;
    }
    const floorNumber = floorNumberValue;
    if (!isFloorNumberValid) {
      setFloorNameError(localizedText("Số tầng phải là số nguyên từ 1 trở lên.", "Floor number must be a whole number greater than or equal to 1."));
      return;
    }
    setFloorNameError("");
    if (editingFloor) {
      if (!editingFloorId) {
        toast({
          variant: "destructive",
          title: localizedText("Không thể sửa tầng", "Could not update floor"),
          description: localizedText("Không tìm thấy mã tầng. Vui lòng tải lại danh sách.", "Floor ID not found. Reload the floor list and try again."),
        });
        return;
      }
      try {
        await updateFloorApi({ floorId: editingFloorId, floorNumber }).unwrap();
        toast({
          variant: "success",
          title: "Cập nhật tầng thành công",
          description: `Đã cập nhật thành tầng ${floorNumber}.`,
        });
      } catch (error) {
        toast({
          variant: "destructive",
          title: "Không thể cập nhật tầng",
          description: getApiErrorMessage(error, "Vui lòng thử lại."),
        });
        return;
      }
      closeCreateFloorModal();
      return;
    }

    if (!selectedBuildingId) {
      toast({
        variant: "destructive",
        title: "Chưa chọn tòa nhà",
        description: "Hãy tạo hoặc chọn một tòa nhà trước khi thêm tầng.",
      });
      return;
    }

    try {
      await createFloorApi({ buildingId: selectedBuildingId, floorNumber }).unwrap();
      toast({
        variant: "success",
        title: "Tạo tầng thành công",
        description: `Đã thêm tầng ${floorNumber}.`,
      });
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Không thể tạo tầng",
        description: getApiErrorMessage(error, "Vui lòng thử lại."),
      });
      return;
    }
    closeCreateFloorModal();
  };
  const removeAmenity = (value: string) => setCreateRoomForm((current) => ({ ...current, amenities: current.amenities.filter((item) => normalizeText(item) !== normalizeText(value)) }));
  const clearAllAmenities = () => setCreateRoomForm((current) => ({ ...current, amenities: [] }));
  const clearRoomFormErrors = (...fields: Array<keyof RoomFormErrors>) => {
    setRoomFormErrors((current) => {
      const next = { ...current };
      fields.forEach((field) => { delete next[field]; });
      return next;
    });
  };
  const addImages = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const availableSlots = Math.max(0, 8 - createRoomForm.images.length);
    const selectedFiles = Array.from(files).slice(0, availableSlots);
    if (selectedFiles.length === 0) return;
    const nextImages = selectedFiles.map((file) => URL.createObjectURL(file));
    setRoomImageFiles((current) => [...current, ...selectedFiles]);
    clearRoomFormErrors("form");
    if (roomImageFiles.length + selectedFiles.length >= 4) clearRoomFormErrors("images");
    setCreateRoomForm((current) => {
      const mergedImages = [...current.images, ...nextImages];
      const nextDefault = current.defaultImage ?? mergedImages[0] ?? null;
      return { ...current, images: mergedImages, defaultImage: nextDefault };
    });
  };
  const removeImage = (image: string) => {
    const removedUploadIndex = image.startsWith("blob:")
      ? createRoomForm.images.filter((item) => item.startsWith("blob:")).indexOf(image)
      : -1;
    if (removedUploadIndex >= 0) {
      setRoomImageFiles((files) => files.filter((_, index) => index !== removedUploadIndex));
    }
    clearRoomFormErrors("form");
    if (!roomFormErrors.images || roomImageFiles.length - Number(removedUploadIndex >= 0) >= 4) {
      clearRoomFormErrors("images");
    }
    setCreateRoomForm((current) => {
      const remaining = current.images.filter((item) => item !== image);
      const nextDefault = current.defaultImage === image ? (remaining[0] ?? null) : current.defaultImage;
      return { ...current, images: remaining, defaultImage: nextDefault };
    });
  };
  const saveRoom = async () => {
    const isEditingRoom = editingRoomId !== null;
    const roomCode = createRoomForm.roomNumber.trim();
    const roomType = createRoomForm.roomType.trim();
    const roomDetails = roomTypeDetails[roomType] ?? roomTypeDetails["Standard Room"];
    const location = `Tòa ${createRoomForm.building} - Tầng ${createRoomForm.floor}`;
    const description = createRoomForm.description.trim();
    const area = Number(createRoomForm.area.replace(/,/g, "."));
    const price = officialRoomPrice;
    const standardCapacity = Number(createRoomForm.standardCapacity);
    const maxExtraGuests = Number(createRoomForm.maxExtraGuests);
    const extraAdultFee = Number(createRoomForm.extraAdultFee || 0);
    const extraChildFee = Number(createRoomForm.extraChildFee || 0);
    const selectedBeds = createRoomForm.bedConfigurations
      .map((bed) => ({ bedTypeId: Number(bed.bedTypeId), quantity: Number(bed.quantity) }))
      .filter((bed) => Number.isSafeInteger(bed.bedTypeId) && bed.bedTypeId > 0 && Number.isSafeInteger(bed.quantity) && bed.quantity > 0);
    const bedType = selectedBeds.map((bed) => {
      const definition = apiBedTypes?.find((item) => item.id === bed.bedTypeId);
      return definition ? `${definition.name ?? definition.bedTypeName} × ${bed.quantity}` : `Loại giường #${bed.bedTypeId} × ${bed.quantity}`;
    }).join(" · ");
    setRoomFormErrors({});
    const errors: RoomFormErrors = {};
    if (!roomCode) errors.roomNumber = localizedText("Vui lòng nhập số phòng.", "Enter a room number.");
    if (rooms.some((room) => room.id.toLowerCase() === roomCode.toLowerCase() && room.id !== editingRoomId)) {
      errors.roomNumber = localizedText("Số phòng đã tồn tại, vui lòng nhập số khác.", "This room number already exists. Enter a different one.");
    }
    if (!roomType || !area || !Number.isFinite(area) || area <= 0 || !price || !standardCapacity || maxExtraGuests < 0 || extraAdultFee < 0 || extraChildFee < 0) {
      errors.form = localizedText("Vui lòng kiểm tra thông tin loại phòng và cấu hình giá trước khi lưu.", "Check the room type and pricing details before saving.");
    }
    if (!isEditingRoom) {
      if (!createRoomForm.building) errors.building = localizedText("Vui lòng chọn tòa nhà.", "Select a building.");
      const selectedFloor = selectedBuildingFloorOptions.find((item) => item.id === createRoomForm.floor || item.name === createRoomForm.floor);
      if (!selectedFloor?.id) errors.floor = localizedText("Vui lòng chọn tầng hợp lệ.", "Select a valid floor.");
      if (roomImageFiles.length < 4) errors.images = localizedText("Vui lòng tải lên ít nhất 4 ảnh phòng.", "Upload at least 4 room photos.");
      if (!description) errors.description = localizedText("Vui lòng nhập mô tả phòng.", "Enter a room description.");
    } else if (!createRoomForm.floor) {
      errors.floor = localizedText("Vui lòng chọn tầng hợp lệ.", "Select a valid floor.");
    }
    const invalidBedQuantities = createRoomForm.bedConfigurations.reduce<Record<number, string>>((bedErrors, bed) => {
      if (!Number.isSafeInteger(Number(bed.quantity)) || Number(bed.quantity) < 1) {
        bedErrors[Number(bed.bedTypeId)] = localizedText("Nhập số lượng giường là số nguyên lớn hơn 0.", "Enter a whole number of beds greater than 0.");
      }
      return bedErrors;
    }, {});
    if (createRoomForm.bedConfigurations.length === 0) {
      errors.beds = localizedText("Vui lòng chọn ít nhất một loại giường.", "Select at least one bed type.");
    } else if (Object.keys(invalidBedQuantities).length > 0) {
      errors.bedQuantities = invalidBedQuantities;
    }
    if (Object.keys(errors).length > 0) {
      setRoomFormErrors(isEditingRoom
        ? { form: errors.form ?? errors.roomNumber ?? errors.floor ?? errors.beds ?? localizedText("Vui lòng kiểm tra lại thông tin phòng.", "Check the room details and try again.") }
        : errors);
      return;
    }
    if (!editingRoomId) {
      const selectedFloor = selectedBuildingFloorOptions.find((item) => item.id === createRoomForm.floor || item.name === createRoomForm.floor);
      const floorId = selectedFloor?.id;
      if (!floorId) return;
      const defaultImageIndex = createRoomForm.defaultImage ? createRoomForm.images.indexOf(createRoomForm.defaultImage) : 0;
      const amenityIds = createRoomForm.amenities
        .map((name) => apiAmenities?.find((amenity) => amenity.name === name)?.id)
        .filter((id): id is number => id !== undefined);
      try {
        await createRoom({
            roomInfo: { roomNumber: roomCode, floorId, roomStatus: statusValues[createRoomForm.status] ?? createRoomForm.status, roomType: roomTypeValues[roomType] ?? roomType, defaultImageIndex: Math.max(defaultImageIndex, 0), amenityIds, beds: selectedBeds },
          imageFiles: roomImageFiles,
        }).unwrap();
        closeCreateRoomModal();
        toast({
          variant: "success",
          title: "Thêm phòng thành công",
          description: "Phòng mới đã được thêm vào danh sách.",
        });
      } catch (error) {
        const errorRecord = error && typeof error === "object" ? error as { data?: unknown; message?: unknown } : {};
        const responseData = errorRecord.data && typeof errorRecord.data === "object" ? errorRecord.data as { message?: unknown } : undefined;
        const message = typeof errorRecord.data === "string"
          ? errorRecord.data
          : typeof responseData?.message === "string"
            ? responseData.message
            : typeof errorRecord.message === "string"
              ? errorRecord.message
              : localizedText("Không thể thêm phòng. Vui lòng thử lại.", "Could not add the room. Please try again.");
        setRoomFormErrors({ form: message });
      }
      return;
    }
    if (!editingRoomDatabaseId) {
      setRoomFormErrors({ form: localizedText("Không tìm thấy ID phòng từ máy chủ. Vui lòng tải lại danh sách phòng.", "The room ID was not found. Reload the room list and try again.") });
      return;
    }
    const updateDefaultImageIndex = createRoomForm.defaultImage ? createRoomForm.images.indexOf(createRoomForm.defaultImage) : 0;
    const updateAmenityIds = createRoomForm.amenities
      .map((name) => amenityCatalog.find((amenity) => amenity.name === name)?.id)
      .filter((id): id is number => id !== undefined);
    try {
      await updateRoomApi({
        roomId: editingRoomDatabaseId,
        room: {
          roomNumber: roomCode,
          floorId: createRoomForm.floor,
          roomStatus: statusValues[rooms.find((item) => item.id === editingRoomId)?.status ?? createRoomForm.status]
            ?? rooms.find((item) => item.id === editingRoomId)?.status
            ?? createRoomForm.status,
          roomType: roomTypeValues[roomType] ?? roomType,
          defaultImageIndex: Math.max(updateDefaultImageIndex, 0),
          amenityIds: updateAmenityIds,
          beds: selectedBeds,
          keptImageUrls: createRoomForm.images.filter((image) => !image.startsWith("blob:")),
        },
        images: roomImageFiles,
      }).unwrap();
    } catch (error) {
      const errorRecord = error && typeof error === "object" ? error as { data?: unknown; message?: unknown } : {};
      const responseData = errorRecord.data && typeof errorRecord.data === "object" ? errorRecord.data as { message?: unknown } : undefined;
      const message = typeof errorRecord.data === "string"
        ? errorRecord.data
        : typeof responseData?.message === "string"
          ? responseData.message
          : typeof errorRecord.message === "string"
            ? errorRecord.message
            : localizedText("Không thể cập nhật phòng. Vui lòng thử lại.", "Could not update the room. Please try again.");
      setRoomFormErrors({ form: message });
      return;
    }
    const orderedImages = createRoomForm.defaultImage
      ? [createRoomForm.defaultImage, ...createRoomForm.images.filter((image) => image !== createRoomForm.defaultImage)]
      : createRoomForm.images;
    const room: Room = {
      id: roomCode,
      name: roomType,
      images: orderedImages.length > 0 ? orderedImages : ["https://images.pexels.com/photos/6876834/pexels-photo-6876834.jpeg"],
      floor: selectedBuildingFloorOptions.find((item) => item.id === createRoomForm.floor)?.name ?? location,
      size: `${area} m²`,
      beds: bedType,
      bedConfigurations: selectedBeds.map((bed) => ({
        ...bed,
        name: apiBedTypes?.find((item) => Number(item.id) === bed.bedTypeId)?.name
          ?? apiBedTypes?.find((item) => Number(item.id) === bed.bedTypeId)?.bedTypeName
          ?? `Loại giường #${bed.bedTypeId}`,
      })),
      capacity: standardCapacity,
      standardCapacity,
      maxExtraGuests,
      extraAdultFee,
      extraChildFee,
      guestPolicy: `Tiêu chuẩn: ${standardCapacity} người · Ghép thêm tối đa: ${maxExtraGuests} người`,
      price,
      status: isEditingRoom
        ? rooms.find((item) => item.id === editingRoomId)?.status ?? createRoomForm.status
        : createRoomForm.status || "Sẵn sàng",
      cleaner: isEditingRoom ? rooms.find((item) => item.id === editingRoomId)?.cleaner ?? "" : "",
      description,
      services: createRoomForm.amenities.length > 0 ? createRoomForm.amenities : ["Wifi tốc độ cao", ...(description ? [description] : [])],
    };
    setRooms((current) => editingRoomId ? current.map((item) => item.id === editingRoomId ? room : item) : [room, ...current]);
    closeCreateRoomModal();
    if (isEditingRoom) {
      toast({
        variant: "booking",
        title: "Cập nhật phòng thành công",
        description: `Thông tin phòng ${roomCode} đã được cập nhật.`,
      });
    }
  };
  const importRoomsFromFile = async (file: File): Promise<boolean> => {
    setImportingRooms(true);
    setRoomImportReport(null);
    setRoomSocketImportProgress(null);
    setRoomImportTaskId("");
    setRoomImportUploadProgress(t("room.importDialog.preparingRoomImport"));
    activeRoomImportTaskIdRef.current = "";
    try {
      const parsed = await parseRoomImportArchive(file, roomImportOptions, rooms.map((room) => room.id));
      setRoomImportReport({ processing: true, rows: parsed.rows });
      if (parsed.rooms.length === 0) {
        setRoomImportReport({
          processing: false,
          rows: parsed.rows,
          archiveError: "Không có dòng phòng hợp lệ để nhập. Hãy xem chi tiết các dòng cần sửa.",
        });
        return true;
      }
      const roomWithLocalFloor = parsed.rooms.find((room) => room.floor.id.startsWith("local-"));
      if (roomWithLocalFloor) {
        throw new Error(`Không tìm thấy ID tầng trên máy chủ cho phòng ${roomWithLocalFloor.roomNumber}. Hãy tải lại danh sách tầng rồi thử lại.`);
      }

      const files = [...new Map(parsed.rooms.flatMap((room) => room.imageFiles)
        .map((image) => [image.name.toLocaleLowerCase(), image])).values()];
      setRoomImportUploadProgress(t("room.importDialog.uploadingImages", { count: files.length }));
      if (!hotelName) {
        throw new Error("Không xác định được tên chi nhánh từ tài khoản đang đăng nhập.");
      }
      const imageUrls = await uploadRoomImagesToCloudinary(files, hotelName, (uploaded, total) => {
        setRoomImportUploadProgress(t("room.importDialog.uploadingImageProgress", { uploaded, total }));
      });
      const request = {
        rooms: parsed.rooms.map((room) => ({
          rowNumber: room.rowNumber,
          roomNumber: room.roomNumber,
          floorId: room.floor.id,
          roomType: roomTypeValues[room.roomType] ?? room.roomType,
          roomStatus: statusValues[room.status] ?? room.status,
          beds: room.beds.map((bed) => ({ bedTypeId: bed.bedTypeId, quantity: bed.quantity })),
          amenityIds: room.amenities.map((name) => {
            const id = roomImportOptions.amenities.find((amenity) => normalizeText(amenity.name) === normalizeText(name))?.id;
            if (!id || !/^\d+$/.test(id)) throw new Error(`Không tìm thấy ID hợp lệ cho tiện ích "${name}".`);
            return Number(id);
          }),
          imageUrls: room.imageFiles.map((image) => {
            const url = imageUrls.get(image.name.toLocaleLowerCase());
            if (!url) throw new Error(`Không tìm thấy URL Cloudinary cho ảnh "${image.name}".`);
            return url;
          }),
        })),
      };
      setRoomImportUploadProgress(t("room.importDialog.sendingRoomData"));
      const { taskId, message } = await startRoomImport(request);
      activeRoomImportTaskIdRef.current = taskId;
      setRoomImportTaskId(taskId);
      setRoomSocketImportProgress({
        taskId,
        percent: 0,
        message: message || "Máy chủ đã tiếp nhận file và đang xử lý.",
        completed: false,
        rows: parsed.rows.filter((row) => !row.passed),
      });
      closeCreateRoomModal();
      return true;
    } catch (error) {
      setRoomImportReport({
        processing: false,
        rows: [],
        archiveError: getRoomImportErrorMessage(error),
      });
      return true;
    } finally {
      setImportingRooms(false);
      setRoomImportUploadProgress("");
    }
  };

  const downloadStructureTemplate = (target: ImportTarget) => {
    try {
      const language = i18n.resolvedLanguage?.startsWith("en") ? "en" : "vi";
      if (target === "buildings") downloadBuildingTemplate(language);
      else downloadFloorTemplate(language, buildings, selectedBuildingId);
    } catch (error) {
      toast({
        variant: "destructive",
        title: localizedText("Không thể tạo file mẫu", "Could not create template"),
        description: error instanceof Error ? error.message : localizedText("Vui lòng thử lại.", "Please try again."),
      });
    }
  };

  const importStructureFile = async (file: File, target: ImportTarget): Promise<boolean> => {
    try {
      const rows = await readImportRows(file);
      if (rows.length === 0) throw new Error(t("room.importDialog.emptyFile"));
      let importedCount = 0;
      let skippedCount = 0;
      const failures: string[] = [];

      if (target === "buildings") {
        const seenNames = new Set(buildings.map((item) => normalizeText(item.name)));
        for (const [index, row] of rows.entries()) {
          const name = getImportedValue(row, ["tên tòa", "ten toa", "tên tòa nhà", "ten toa nha", "building name", "building", "name"]);
          if (!name) {
            failures.push(localizedText(`Dòng ${index + 2}: thiếu tên tòa nhà.`, `Row ${index + 2}: building name is required.`));
            continue;
          }
          const normalizedName = normalizeText(name);
          if (seenNames.has(normalizedName)) {
            skippedCount += 1;
            continue;
          }
          try {
            await createBuildingApi({ name }).unwrap();
            seenNames.add(normalizedName);
            importedCount += 1;
          } catch (error) {
            failures.push(`${name}: ${getApiErrorMessage(error, localizedText("không thể tạo tòa nhà.", "could not create building."))}`);
          }
        }
      } else {
        const defaultBuilding = buildings.find((item) => item.id === selectedBuildingId);
        const seenFloors = new Set(hotelFloorOptions.map((item) => `${item.buildingId}:${Number(item.name)}`));
        if (!defaultBuilding && rows.some((row) => !getImportedValue(row, ["tòa", "tòa nhà", "ten toa", "building", "building name", "building code"]))) {
          throw new Error(localizedText("Không tìm thấy tòa nhà đang chọn. Vui lòng tải lại danh sách.", "The selected building could not be found. Reload the building list and try again."));
        }
        for (const [index, row] of rows.entries()) {
          const rawFloor = getImportedValue(row, ["số tầng", "tầng", "floor number", "floor", "floorNumber"]);
          const floorNumber = Number(rawFloor);
          if (!rawFloor || !Number.isSafeInteger(floorNumber) || floorNumber < 1) {
            failures.push(localizedText(`Dòng ${index + 2}: số tầng phải là số nguyên từ 1 trở lên.`, `Row ${index + 2}: floor number must be a whole number greater than or equal to 1.`));
            continue;
          }
          const rawBuilding = getImportedValue(row, ["tòa", "tòa nhà", "ten toa", "tên tòa", "building", "building name", "building code"]);
          const targetBuilding = rawBuilding
            ? buildings.find((item) =>
              normalizeText(item.name) === normalizeText(rawBuilding)
              || item.id.toLocaleLowerCase() === rawBuilding.toLocaleLowerCase()
              || normalizeText(item.name.replace(/^Tòa\s*/i, "Building ")) === normalizeText(rawBuilding),
            )
            : defaultBuilding;
          if (!targetBuilding) {
            failures.push(localizedText(`Dòng ${index + 2}: không tìm thấy tòa nhà "${rawBuilding}".`, `Row ${index + 2}: building "${rawBuilding}" was not found.`));
            continue;
          }
          const floorKey = `${targetBuilding.id}:${floorNumber}`;
          if (seenFloors.has(floorKey)) {
            skippedCount += 1;
            continue;
          }
          try {
            await createFloorApi({ buildingId: targetBuilding.id, floorNumber }).unwrap();
            seenFloors.add(floorKey);
            importedCount += 1;
          } catch (error) {
            failures.push(localizedText(
              `${targetBuilding.name} · Tầng ${floorNumber}: ${getApiErrorMessage(error, "không thể tạo tầng.")}`,
              `${targetBuilding.name} · Floor ${floorNumber}: ${getApiErrorMessage(error, "could not create floor.")}`,
            ));
          }
        }
      }

      if (importedCount === 0) {
        const details = failures.slice(0, 5).join("\n");
        throw new Error(details || localizedText("Không có dữ liệu mới hợp lệ để nhập.", "There is no valid new data to import."));
      }
      const entity = target === "buildings"
        ? localizedText("tòa nhà", "buildings")
        : localizedText("tầng", "floors");
      const failureSummary = failures.length
        ? localizedText(` ${failures.length} dòng lỗi: ${failures.slice(0, 3).join(" ")}`, ` ${failures.length} rows failed: ${failures.slice(0, 3).join(" ")}`)
        : "";
      toast({
        variant: failures.length ? "destructive" : "success",
        title: localizedText("Nhập file hoàn tất", "File import complete"),
        description: localizedText(
          `Đã thêm ${importedCount} ${entity}.${skippedCount ? ` Bỏ qua ${skippedCount} dòng trùng.` : ""}${failureSummary}`,
          `Added ${importedCount} ${entity}.${skippedCount ? ` Skipped ${skippedCount} duplicate rows.` : ""}${failureSummary}`,
        ),
      });
      return true;
    } catch (error) {
      toast({
        variant: "destructive",
        title: localizedText("Không thể nhập file", "Could not import file"),
        description: error instanceof Error ? error.message : t("room.importDialog.couldNotReadFile"),
      });
      return false;
    }
  };
  const closeStructureImportDialog = () => setStructureImportTarget(null);

  const handleDeleteBuilding = async (target: Building) => {
    setDeletingBuildingId(target.id);
    try {
      await deleteBuildingApi(target.id).unwrap();
      setBuildings((current) => {
        const next = current.filter((item) => item.id !== target.id);
        if (selectedBuildingId === target.id) {
          setSelectedBuildingId(next[0]?.id ?? "");
        }
        return next;
      });
      toast({
        title: localizedText("Xóa tòa nhà thành công", "Building deleted"),
        description: localizedText(`Đã xóa tòa nhà ${target.name}.`, `Deleted building ${target.name}.`),
      });
    } catch (error) {
      toast({
        variant: "destructive",
        title: localizedText("Không thể xóa tòa nhà", "Could not delete building"),
        description: getApiErrorMessage(error, localizedText("Tòa nhà vẫn còn tầng trực thuộc hoặc đang được sử dụng.", "Building still has floors or is in use.")),
      });
    } finally {
      setDeletingBuildingId(null);
    }
  };

  const handleDeleteFloor = async (floorName: string) => {
    const floorId = apiFloorOptions.find((option) => option.name === floorName)?.id;
    if (!floorId) {
      toast({
        variant: "destructive",
        title: localizedText("Không thể xóa tầng", "Could not delete floor"),
        description: localizedText("Không tìm thấy ID tầng từ máy chủ. Vui lòng tải lại danh sách.", "Floor ID not found. Please reload."),
      });
      return;
    }
    setDeletingFloor(floorName);
    try {
      await deleteFloorApi(floorId).unwrap();
      setFloors((current) => current.filter((item) => item !== floorName));
      toast({
        title: localizedText("Xóa tầng thành công", "Floor deleted"),
        description: localizedText(`Đã xóa tầng ${floorName}.`, `Deleted floor ${floorName}.`),
      });
    } catch (error) {
      toast({
        variant: "destructive",
        title: localizedText("Không thể xóa tầng", "Could not delete floor"),
        description: getApiErrorMessage(error, localizedText("Tầng vẫn còn phòng trực thuộc hoặc đang được sử dụng.", "Floor still has rooms or is in use.")),
      });
    } finally {
      setDeletingFloor(null);
    }
  };

  return <section className="mt-6 rounded-2xl border border-slate-200/80 bg-white shadow-sm">
    {detailRoom && <RoomDetailModal room={detailRoom} onClose={() => setDetailRoom(null)} />}
    {activeTab !== "pricing" && <>
      <div className="flex flex-col gap-4 border-b border-slate-100 p-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h3 className="font-bold text-slate-900">
            {activeTab === "rooms" ? t("room.roomList") : activeTab === "buildings" ? t("room.buildingList") : t("room.floorManagement")}
          </h3>
          <p className="mt-1 text-sm text-slate-500">
            {activeTab === "rooms" ? `${filtered.length} ${t("room.roomsAtBranch")} · ${t("room.realTimeUpdate")}` : activeTab === "buildings" ? t("room.buildingCount", { count: filteredBuildings.length }) : `${t("room.floorCount", { count: floors.length })} · ${buildings.find((item) => item.id === selectedBuildingId)?.name ?? ""}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canManageRooms && (activeTab === "rooms" || activeTab === "buildings" || activeTab === "floors") && <button
            type="button"
            onClick={() => {
              if (activeTab === "rooms") openCreateRoomModal();
              else if (activeTab === "buildings") openCreateBuildingModal();
              else openCreateFloorModal();
            }}
            disabled={importingRooms}
            className={addActionButtonClassName}
          >
            <Plus size={16} />{activeTab === "rooms" ? t("room.addRoom") : activeTab === "buildings" ? t("room.addBuilding") : t("room.addFloor")}
          </button>
          }
        </div>
      </div>
      <div className="flex flex-wrap border-b border-slate-100 bg-slate-50/60 p-2">
        <button type="button" onClick={() => setActiveTab("rooms")} className={`min-w-36 flex-1 rounded-lg px-4 py-2.5 text-sm font-semibold transition ${activeTab === "rooms" ? "bg-white text-blue-700 shadow-sm" : "text-slate-500 hover:bg-white/70"}`}>{t("navigation.rooms")}</button>
        {canViewRoomStructure && <button type="button" onClick={() => setActiveTab("buildings")} className={`min-w-36 flex-1 rounded-lg px-4 py-2.5 text-sm font-semibold transition ${activeTab === "buildings" ? "bg-white text-blue-700 shadow-sm" : "text-slate-500 hover:bg-white/70"}`}>{t("room.buildings")}</button>}
        {canViewRoomStructure && <button type="button" onClick={() => setActiveTab("floors")} className={`min-w-36 flex-1 rounded-lg px-4 py-2.5 text-sm font-semibold transition ${activeTab === "floors" ? "bg-white text-blue-700 shadow-sm" : "text-slate-500 hover:bg-white/70"}`}>{t("room.floors")}</button>}
      </div>
    </>}
    {canViewRoomStructure && activeTab === "buildings" && <>
      {isBuildingsError && <p className="border-b border-rose-100 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">Không thể tải danh sách tòa nhà.</p>}
      {isBuildingsLoading && <p className="border-b border-blue-100 bg-blue-50 px-4 py-3 text-xs font-medium text-blue-700">Đang tải danh sách tòa nhà...</p>}
      <BuildingManagementPanel
        query={buildingQuery}
        filteredBuildings={filteredBuildings}
        floorCountsByBuilding={buildingFloorCounts}
        onQueryChange={setBuildingQuery}
        onEdit={openEditBuildingModal}
        onDelete={handleDeleteBuilding}
        deletingBuildingId={deletingBuildingId}
        canManage={canManageRooms}
      />
    </>}
    {canViewRoomStructure && activeTab === "floors" && <>
      {isBuildingsError && <p className="border-b border-rose-100 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">Không thể tải danh sách tòa nhà.</p>}
      {isBuildingsLoading && <p className="border-b border-blue-100 bg-blue-50 px-4 py-3 text-xs font-medium text-blue-700">Đang tải danh sách tòa nhà...</p>}
      {isFloorsError && <p className="border-b border-rose-100 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">Không thể tải danh sách tầng của tòa nhà này.</p>}
      {(isFloorsLoading || isFloorsFetching) && <p className="border-b border-blue-100 bg-blue-50 px-4 py-3 text-xs font-medium text-blue-700">Đang tải danh sách tầng...</p>}
      <FloorManagementPanel
        floors={floors}
        rooms={rooms}
        buildings={buildings}
        selectedBuildingId={selectedBuildingId}
        onBuildingChange={setSelectedBuildingId}
        onEdit={openEditFloorModal}
        onDelete={handleDeleteFloor}
        deletingFloor={deletingFloor}
        canManage={canManageRooms}
      />
    </>}
    {structureImportTarget && <BulkImportDialog
      open
      onOpenChange={(open) => { if (!open) closeStructureImportDialog(); }}
      eyebrow={localizedText("QUẢN LÝ CƠ SỞ VẬT CHẤT", "FACILITY MANAGEMENT")}
      title={structureImportTarget === "buildings"
        ? localizedText("Nhập tòa nhà từ Excel", "Import buildings from Excel")
        : localizedText("Nhập tầng từ Excel", "Import floors from Excel")}
      description={structureImportTarget === "buildings"
        ? localizedText("Tải file mẫu, điền tên các tòa nhà rồi chọn file để thêm vào khách sạn.", "Download the template, enter building names, then upload it to add them to the hotel.")
        : localizedText("Tải file mẫu, chọn tòa nhà và nhập số tầng nguyên dương cần thêm.", "Download the template, select a building, and enter the positive whole-number floors to add.")}
      templateLabel={structureImportTarget === "buildings"
        ? localizedText("Tải file Excel mẫu tòa nhà", "Download building Excel template")
        : localizedText("Tải file Excel mẫu tầng", "Download floor Excel template")}
      onDownloadTemplate={() => downloadStructureTemplate(structureImportTarget)}
      acceptedFileTypes=".xlsx,.csv"
      fileLabel={localizedText("Chọn file Excel hoặc CSV", "Choose an Excel or CSV file")}
      validateFile={(file) => /\.(xlsx|csv)$/i.test(file.name)
        ? null
        : localizedText("Vui lòng chọn file .xlsx hoặc .csv.", "Choose an .xlsx or .csv file.")}
      instructions={structureImportTarget === "buildings"
        ? <p>{localizedText("Cột bắt buộc: Tên tòa nhà. Mã tòa được hệ thống tự tạo; các tòa trùng tên sẽ được bỏ qua.", "Required column: Building name. Building codes are generated automatically; duplicate names are skipped.")}</p>
        : <p>{localizedText("Các cột: Tòa nhà (có thể để trống để dùng tòa đang chọn) và Số tầng. Chỉ nhận số nguyên từ 1 trở lên; tầng đã có sẽ được bỏ qua.", "Columns: Building (optional; uses the selected building when blank) and Floor number. Only whole numbers of at least 1 are accepted; existing floors are skipped.")}</p>}
      uploadLabel={localizedText("Nhập dữ liệu", "Import data")}
      onUpload={async (file) => {
        const imported = await importStructureFile(file, structureImportTarget);
        if (imported) {
          if (structureImportTarget === "buildings") closeCreateBuildingModal();
          else closeCreateFloorModal();
        }
        return imported;
      }}
    />}
    {(roomImportReport || roomSocketImportProgress) && (
      <RoomImportProgressCard
        processing={roomImportReport?.processing ?? false}
        rows={roomSocketImportProgress?.rows ?? roomImportReport?.rows ?? []}
        archiveError={roomImportReport?.archiveError}
        liveProgress={roomSocketImportProgress ?? undefined}
        onDismiss={() => {
          setRoomImportReport(null);
          setRoomSocketImportProgress(null);
          activeRoomImportTaskIdRef.current = "";
          setRoomImportTaskId("");
        }}
      />
    )}
    {activeTab === "rooms" && <RoomListTab
       canManageRooms={canManageRooms}
       canUpdateRoomStatus={canUpdateRoomStatus}
      localizeRoomType={localizedRoomType}
      filtered={filtered}
      paginatedRooms={paginatedRooms}
      buildings={buildings}
      floors={hotelFloorNames}
      roomTypes={availableRoomTypes}
      statuses={availableRoomStatuses}
      statusStyle={statusStyle}
      query={query}
      onQueryChange={setQuery}
      building={building}
      onBuildingChange={setBuilding}
      floor={floor}
      onFloorChange={setFloor}
      roomType={roomType}
      onRoomTypeChange={setRoomType}
      status={status}
      onStatusChange={setStatus}
      statusMenuRoom={statusMenuRoom}
      setStatusMenuRoom={setStatusMenuRoom}
      safePage={safePage}
      pageSize={pageSize}
      onPageChange={setPage}
      onPageSizeChange={setPageSize}
      onUpdateRoom={updateRoom}
      onEditRoom={openEditRoomModal}
      onShowGallery={(room) => { setGalleryRoom(room); setGalleryIndex(0); }}
      onShowDetails={setDetailRoom}
      isLoading={isRoomsLoading || isRoomsFetching}
      isError={isRoomsError}
      onRefresh={async () => {
        try {
          await refetchRooms().unwrap();
        } catch {
          toast({
            variant: "destructive",
            title: localizedText("Không thể tải lại danh sách phòng.", "Could not reload rooms."),
          });
        }
      }}
    />}
    {activeTab === "pricing" && (
      <div className="p-6 space-y-6">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h4 className="text-xl font-bold text-slate-900">{t("room.pricingConfig.title")}</h4>
            <p className="mt-1 text-xs text-slate-500">{t("room.pricingConfig.description")}</p>
          </div>
        </div>
        {pricingMode === "branch" && isBranchPoliciesLoading && <p className="rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-700">{t("room.pricingConfig.loading")}</p>}
        {pricingMode === "branch" && isBranchPoliciesError && (
          <div className="flex items-center justify-between rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
            <span>{t("room.pricingConfig.loadError")}</span>
            <button
              type="button"
              onClick={() => refetchBranchPolicies()}
              className="ml-3 rounded-md bg-rose-600 px-3 py-1 font-semibold text-white shadow-xs hover:bg-rose-700 transition"
            >
              {t("room.pricingConfig.retry")}
            </button>
          </div>
        )}
        {pricingMode === "branch" && pricingSaveError && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">{pricingSaveError}</p>}
        <div className="flex rounded-xl border border-slate-200 bg-slate-100 p-1">
          <button type="button" onClick={() => setPricingMode("branch")} className={`flex-1 flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-bold transition ${pricingMode === "branch" ? "bg-white text-blue-700 shadow-xs" : "text-slate-500 hover:text-slate-800"}`}>
            <Building2 size={16} />{t("room.pricingConfig.byRoomType")}
          </button>
          <button
            type="button"
            onClick={() => setPricingMode("event")}
            className={`flex-1 flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-bold transition ${
              pricingMode === "event" ? "bg-white text-blue-700 shadow-xs" : "text-slate-500 hover:text-slate-800"
            }`}
          >
            <CalendarDays size={16} />
            {t("room.pricingConfig.byEvent")}
          </button>
        </div>

        {pricingMode === "branch" ? (
          <div className="space-y-6">
            {editingPricingType && (() => {
              const entry = roomTypePricing.find((item) => item.roomType === editingPricingType);
              if (!entry) return null;
              const draft = pricingDrafts[entry.roomType] || {
                price: String(entry.price),
                extraAdultFee: String(entry.extraAdultFee),
                extraChildFee: String(entry.extraChildFee),
                standardCapacity: String(entry.standardCapacity),
                maxExtraGuests: String(entry.maxExtraGuests),
              };
              const isModified = String(draft.price) !== String(entry.price) || String(draft.extraAdultFee) !== String(entry.extraAdultFee) || String(draft.extraChildFee) !== String(entry.extraChildFee) || String(draft.standardCapacity) !== String(entry.standardCapacity) || String(draft.maxExtraGuests) !== String(entry.maxExtraGuests);

              return (
                <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/40 p-4" onMouseDown={() => setEditingPricingType(null)}>
                  <div className="w-full max-w-lg rounded-[28px] border border-slate-200 bg-white p-5 shadow-[0_18px_60px_rgba(15,23,42,0.12)]" onMouseDown={(event) => event.stopPropagation()}>
                    <div className="mb-4 flex items-start justify-between gap-3">
                      <div>
                        <h3 className="mt-2 text-lg font-bold leading-none tracking-[-0.02em] text-slate-600">{t("room.pricingConfig.editRoomType")}</h3>
                        <h3 className="mt-2 text-base font-black leading-none tracking-[-0.03em] text-slate-900">{localizedRoomType(entry.roomType)}</h3>
                      </div>
                      <button type="button" onClick={() => setEditingPricingType(null)} className="grid h-11 w-11 place-items-center rounded-2xl border border-slate-200 bg-slate-50 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700">
                        <X size={20} />
                      </button>
                    </div>

                    <div className="space-y-3 text-sm">
                      <div>
                        <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                          {t("room.pricingConfig.standardCapacity")}
                          <span className="ml-1 text-red-500">*</span>
                        </label>
                        <input
                          type="number"
                          min="1"
                          value={draft.standardCapacity}
                          onChange={(event) => handlePricingDraftChange(entry.roomType, "standardCapacity", event.target.value)}
                          className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-base font-semibold text-slate-800 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                        />
                      </div>

                      <div>
                        <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                          {t("room.pricingConfig.extraGuestCapacity")}
                          <span className="ml-1 text-red-500">*</span>
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={draft.maxExtraGuests}
                          onChange={(event) => handlePricingDraftChange(entry.roomType, "maxExtraGuests", event.target.value)}
                          className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-base font-semibold text-slate-800 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                        />
                      </div>

                      <div>
                        <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                          {t("room.pricingConfig.pricePerNight")}
                          <span className="ml-1 text-red-500">*</span>
                        </label>
                        <div className="relative">
                          <input
                            type="number"
                            min="0"
                            step="1000"
                            value={draft.price}
                            onChange={(event) => handlePricingDraftChange(entry.roomType, "price", event.target.value)}
                            className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 pr-12 text-base font-semibold text-slate-800 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">{t("room.pricingConfig.currency")}</span>
                        </div>
                      </div>

                      <div>
                        <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                          {t("room.pricingConfig.extraAdultFee")}
                          <span className="ml-1 text-red-500">*</span>
                        </label>
                        <div className="relative">
                          <input
                            type="number"
                            min="0"
                            step="1000"
                            value={draft.extraAdultFee}
                            onChange={(event) => handlePricingDraftChange(entry.roomType, "extraAdultFee", event.target.value)}
                            className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 pr-12 text-base font-semibold text-slate-800 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">{t("room.pricingConfig.currency")}</span>
                        </div>
                      </div>

                      <div>
                        <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                          {t("room.pricingConfig.extraChildFee")}
                          <span className="ml-1 text-red-500">*</span>
                        </label>
                        <div className="relative">
                          <input
                            type="number"
                            min="0"
                            step="1000"
                            value={draft.extraChildFee}
                            onChange={(event) => handlePricingDraftChange(entry.roomType, "extraChildFee", event.target.value)}
                            className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 pr-12 text-base font-semibold text-slate-800 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">{t("room.pricingConfig.currency")}</span>
                        </div>
                      </div>
                    </div>

                    <div className="mt-5 flex justify-end gap-3 border-t border-slate-100 pt-4">
                      <div className="flex gap-3">
                        <button type="button" onClick={() => setEditingPricingType(null)} className="h-12 rounded-xl border border-slate-200 bg-slate-50 px-6 text-base font-bold text-slate-600 transition hover:bg-slate-100">{t("room.pricingConfig.cancel")}</button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (await saveRoomTypePricing(entry.roomType)) setEditingPricingType(null);
                          }}
                          className={`h-12 rounded-xl px-6 text-base font-bold text-white transition ${isModified ? "bg-blue-600 hover:bg-blue-700" : "bg-slate-300"}`}
                          disabled={!isModified || !entry.policyId || isUpdatingPolicy}
                        >
                          {isUpdatingPolicy ? t("room.pricingConfig.saving") : t("room.pricingConfig.save")}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-2 2xl:grid-cols-4">
              {roomTypePricing.map((entry) => {
                const fallbackDetails = roomTypeDetails[entry.roomType] ?? {
                  area: entry.area ? `${entry.area} m²` : "N/A",
                  beds: "",
                  capacity: entry.capacity || entry.standardCapacity || 1,
                  guestPolicy: "",
                  price: entry.price,
                  description: "",
                };
                const details = roomTypeDetails[entry.roomType] ? roomTypeDetails[entry.roomType] : fallbackDetails;
                const displayArea = entry.area ? `${entry.area} m²` : details.area;
                const displayCapacity = entry.capacity || details.capacity || entry.standardCapacity;
                const draft = pricingDrafts[entry.roomType] || {
                  price: String(entry.price),
                  extraAdultFee: String(entry.extraAdultFee),
                  extraChildFee: String(entry.extraChildFee),
                  standardCapacity: String(entry.standardCapacity),
                  maxExtraGuests: String(entry.maxExtraGuests),
                };

                const currentPriceNum = Number(draft.price) || 0;
                const currentAdultFeeNum = Number(draft.extraAdultFee) || 0;
                const currentChildFeeNum = Number(draft.extraChildFee) || 0;
                const currentStandardCapacity = Number(draft.standardCapacity) || entry.standardCapacity || 1;
                const currentMaxExtraGuests = Number(draft.maxExtraGuests) || entry.maxExtraGuests || 0;

                const isModified =
                  String(draft.price) !== String(entry.price) ||
                  String(draft.extraAdultFee) !== String(entry.extraAdultFee) ||
                  String(draft.extraChildFee) !== String(entry.extraChildFee) ||
                  String(draft.standardCapacity) !== String(entry.standardCapacity) ||
                  String(draft.maxExtraGuests) !== String(entry.maxExtraGuests);

                const theme =
                  entry.roomType === "Suite Room"
                    ? { iconBg: "bg-amber-500/15 text-amber-700", accent: "bg-amber-500" }
                    : entry.roomType === "Deluxe Room"
                    ? { iconBg: "bg-violet-500/15 text-violet-700", accent: "bg-violet-500" }
                    : entry.roomType === "Family Room"
                    ? { iconBg: "bg-emerald-500/15 text-emerald-700", accent: "bg-emerald-500" }
                    : { iconBg: "bg-blue-500/15 text-blue-700", accent: "bg-blue-500" };

                return (
                  <div
                    key={entry.roomType}
                    className="flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${theme.iconBg}`}>
                            <BedDouble size={20} />
                          </div>
                          <div className="w-full">
                            <h5 className="text-base font-bold text-slate-900">{localizedRoomType(entry.roomType)}</h5>
                            <div className={`mt-1 h-1 w-20 rounded-full ${theme.accent}`} />
                            {details && (
                              <p className="mt-2 text-xs text-slate-500">
                                {displayArea} · {t("room.pricingConfig.people", { count: displayCapacity })}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-600">
                            {t("room.pricingConfig.roomCount", { count: entry.count })}
                          </span>
                          <button
                            type="button"
                            onClick={() => setEditingPricingType(entry.roomType)}
                            className={editIconButtonClassName}
                            title={t("room.pricingConfig.edit")}
                          >
                            <Pencil size={14} />
                          </button>
                        </div>
                      </div>

                      <div className="grid gap-2 border-t border-slate-100 pt-3">
                        <div className="flex items-center justify-between text-xs text-slate-500">
                          <span>{t("room.pricingConfig.standard")}</span>
                          <strong className="text-sm font-bold text-slate-900">{t("room.pricingConfig.people", { count: currentStandardCapacity })}</strong>
                        </div>
                        <div className="flex items-center justify-between text-xs text-slate-500">
                          <span>{t("room.pricingConfig.extraGuestsAllowed")}</span>
                          <strong className="text-sm font-bold text-slate-900">{t("room.pricingConfig.people", { count: currentMaxExtraGuests })}</strong>
                        </div>
                        <div className="flex items-center justify-between text-xs text-slate-500">
                          <span>{t("room.pricingConfig.pricePerNight")}</span>
                          <strong className="text-sm font-bold text-slate-900">{formatPricingMoney(currentPriceNum)}</strong>
                        </div>
                        <div className="flex items-center justify-between text-xs text-slate-500">
                          <span>{t("room.pricingConfig.extraAdultFee")}</span>
                          <strong className="font-semibold text-slate-700">{t("room.pricingConfig.adultFeePerPerson", { price: formatPricingMoney(currentAdultFeeNum) })}</strong>
                        </div>
                        <div className="flex items-center justify-between text-xs text-slate-500">
                          <span>{t("room.pricingConfig.extraChildFee")}</span>
                          <strong className="font-semibold text-slate-700">{t("room.pricingConfig.childFeePerPerson", { price: formatPricingMoney(currentChildFeeNum) })}</strong>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            <EventPricingCalendar />
          </div>
        )}
      </div>
    )}
    {showCreateBuilding && <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-slate-950/70 p-4 backdrop-blur-[1px]" onMouseDown={() => { if (!isCreatingBuilding) closeCreateBuildingModal(); }}>
      <div role="dialog" aria-modal="true" className="my-auto w-full max-w-xl rounded-2xl bg-white p-5 shadow-2xl sm:p-6" onMouseDown={(event) => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-4">
          <div><p className="text-xs font-bold uppercase tracking-wider text-blue-600">{localizedText("Quản lý cơ sở vật chất", "FACILITY MANAGEMENT")}</p><h3 className="mt-1 text-lg font-bold text-slate-900">{editingBuildingId ? localizedText("Sửa tòa nhà", "Edit building") : localizedText("Tạo tòa nhà mới", "Create new building")}</h3><p className="mt-1 text-sm leading-5 text-slate-500">{editingBuildingId ? localizedText("Cập nhật tên tòa nhà.", "Update the building name.") : localizedText("Nhập tên tòa nhà; mã sẽ được tạo sau khi lưu.", "Enter a building name; its code will be generated when saved.")}</p></div>
        <div className="flex shrink-0 items-center gap-2">
          {!editingBuildingId && <button type="button" onClick={() => setStructureImportTarget("buildings")} disabled={isCreatingBuilding} className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"><Upload size={14} />{localizedText("Nhập từ Excel", "Import from Excel")}</button>}
          <button type="button" onClick={closeCreateBuildingModal} disabled={isCreatingBuilding || isUpdatingBuilding} aria-label={localizedText("Đóng", "Close")} className="shrink-0 rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"><X size={18} /></button>
        </div>
        </div>
        <div className="mt-4 space-y-4">
          <label className="block text-sm font-semibold text-slate-700">
            {localizedText("Tên tòa nhà", "Building name")} <span className="text-rose-500">*</span>
            <input autoFocus value={buildingForm.name} onChange={(event) => {
              setBuildingForm((current) => ({ ...current, name: event.target.value }));
              setBuildingNameError("");
            }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void saveBuilding(); } }} aria-invalid={Boolean(buildingNameError)} aria-describedby={buildingNameError ? "building-name-error" : undefined} placeholder={localizedText("Ví dụ: Tòa Sunrise", "e.g. Sunrise Building")} className={`mt-1.5 h-10 w-full rounded-lg border px-3 text-sm font-normal outline-none transition focus:ring-2 ${buildingNameError ? "border-rose-400 focus:border-rose-400 focus:ring-rose-100" : "border-slate-200 focus:border-blue-400 focus:ring-blue-100"}`} />
            {buildingNameError && <span id="building-name-error" role="alert" className="mt-1 block text-xs font-normal text-rose-600">{buildingNameError}</span>}
          </label>
        </div>
        <div className="mt-6 flex justify-start gap-2"><button type="button" onClick={() => void saveBuilding()} disabled={isCreatingBuilding || isUpdatingBuilding} className="rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">{isCreatingBuilding || isUpdatingBuilding ? localizedText("Đang lưu...", "Saving...") : editingBuildingId ? localizedText("Lưu thay đổi", "Save changes") : localizedText("Tạo tòa nhà", "Create building")}</button><button type="button" onClick={closeCreateBuildingModal} disabled={isCreatingBuilding || isUpdatingBuilding} className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50">{localizedText("Hủy", "Cancel")}</button></div>
      </div>
    </div>}
    {showCreateFloor && <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-slate-950/70 p-4 backdrop-blur-[1px]" onMouseDown={() => { if (!isCreatingFloor && !isUpdatingFloor) closeCreateFloorModal(); }}>
      <div role="dialog" aria-modal="true" className="my-auto w-full max-w-xl rounded-2xl bg-white p-5 shadow-2xl sm:p-6" onMouseDown={(event) => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-4">
          <div><p className="text-xs font-bold uppercase tracking-wider text-blue-600">{t("room.floorManagement")}</p><h3 className="mt-1 text-lg font-bold text-slate-900">{editingFloor ? t("room.editFloor") : t("room.createFloor")}</h3><p className="mt-1 text-sm leading-5 text-slate-500">{editingFloor ? t("room.editFloorDescription") : t("room.createFloorDescription")}</p></div>
        <div className="flex shrink-0 items-center gap-2">
          {!editingFloor && <button type="button" onClick={() => setStructureImportTarget("floors")} disabled={isCreatingFloor || isUpdatingFloor} className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"><Upload size={14} />{localizedText("Nhập từ Excel", "Import from Excel")}</button>}
          <button type="button" onClick={closeCreateFloorModal} disabled={isCreatingFloor || isUpdatingFloor} aria-label={localizedText("Đóng", "Close")} className="shrink-0 rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"><X size={18} /></button>
        </div>
        </div>
        <label className="mt-4 block text-sm font-semibold text-slate-700">{localizedText("Tòa nhà", "Building")} <span className="text-rose-500">*</span><select value={selectedBuildingId} onChange={(event) => setSelectedBuildingId(event.target.value)} disabled={Boolean(editingFloor) || buildings.length === 0 || isCreatingFloor || isUpdatingFloor} className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm font-normal outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50">{buildings.map((item) => <option key={item.id} value={item.id}>{localizedBuildingName(item.name)}</option>)}</select></label>
        <label className="mt-4 block text-sm font-semibold text-slate-700">
          {localizedText("Số tầng", "Floor number")} <span className="text-rose-500">*</span>
          <input autoFocus type="number" min="1" step="1" value={floorForm.name} aria-invalid={Boolean(floorNameError)} aria-describedby={floorNameError ? "floor-number-error" : undefined} onChange={(event) => {
            setFloorForm({ name: event.target.value });
            setFloorNameError("");
          }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void saveFloor(); } }} placeholder={localizedText("Nhập số tầng từ 1 trở lên", "Enter a floor number from 1 or higher")} className={`mt-1.5 h-10 w-full rounded-lg border px-3 text-sm font-normal outline-none transition focus:ring-2 ${floorNameError ? "border-rose-400 focus:border-rose-400 focus:ring-rose-100" : "border-slate-200 focus:border-blue-400 focus:ring-blue-100"}`} />
          {floorNameError && <span id="floor-number-error" role="alert" className="mt-1 block text-xs font-normal text-rose-600">{floorNameError}</span>}
        </label>
        <div className="mt-6 flex justify-start gap-2"><button type="button" onClick={() => void saveFloor()} disabled={!selectedBuildingId || isCreatingFloor || isUpdatingFloor} className="rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200">{isCreatingFloor || isUpdatingFloor ? localizedText("Đang lưu...", "Saving...") : t("common.save")}</button><button type="button" onClick={closeCreateFloorModal} disabled={isCreatingFloor || isUpdatingFloor} className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50">{t("common.cancel")}</button></div>
      </div>
    </div>}
    {showCreateRoom && !editingRoomId && (
      <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/45 p-4" onMouseDown={closeCreateRoomModal}>
        <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-[26px] border border-slate-200 bg-[#f3f4f6] shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
          <div className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-4">
            <div>
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-blue-600">
                <span className="inline-flex h-2 w-2 rounded-full bg-blue-500" />
                <span>{t(editingRoomId ? "room.editRoomBadge" : "room.createRoomBadge")}</span>
              </div>
              <h3 className="mt-2 text-2xl font-bold tracking-tight text-slate-900">{t(editingRoomId ? "room.editRoomTitle" : "room.createRoomTitle")}</h3>
            </div>
            <button type="button" onClick={closeCreateRoomModal} aria-label={t("common.cancel")} className="rounded-xl p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700">
              <X size={20} />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1 border-b border-slate-200 bg-white px-5 py-3">
            <button type="button" onClick={() => setRoomEntryMode("manual")} aria-pressed={roomEntryMode === "manual"} className={`inline-flex h-10 items-center justify-center gap-2 rounded-lg text-sm font-semibold ${roomEntryMode === "manual" ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-50"}`}>
              <Plus size={15} />{localizedText("Tạo thủ công", "Create manually")}
            </button>
            <button type="button" onClick={() => setRoomEntryMode("file")} aria-pressed={roomEntryMode === "file"} className={`inline-flex h-10 items-center justify-center gap-2 rounded-lg text-sm font-semibold ${roomEntryMode === "file" ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-50"}`}>
              <Upload size={15} />{localizedText("Nhập từ Excel", "Import from Excel")}
            </button>
          </div>

          {roomEntryMode === "manual" && <>
          <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="grid gap-5 p-5 lg:grid-cols-[1.4fr_0.8fr]">
            <div className="space-y-5">
              {roomFormErrors.form && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">{roomFormErrors.form}</p>}
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 text-slate-600">1</span>
                  {t("room.createForm.basicInformation")}
                </div>

                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <label className="block text-sm font-semibold text-slate-700">
                    {t("room.roomType")} <span className="text-rose-500">*</span>
                    {isRoomTypesError && <p className="mt-1 text-xs font-normal text-rose-600">{t("room.createForm.roomTypesError")}</p>}
                    {isRoomTypeDetailLoading && <p className="mt-1 text-xs font-normal text-blue-600">{t("room.createForm.loadingRoomTypeDetails")}</p>}
                    {isRoomTypeDetailError && <p className="mt-1 text-xs font-normal text-rose-600">{t("room.createForm.roomTypeDetailsError")}</p>}
                    <select disabled={isRoomTypesLoading || isRoomTypesError || availableRoomTypes.length === 0} value={createRoomForm.roomType} onChange={(event) => setCreateRoomForm((current) => ({ ...current, roomType: event.target.value, ...roomFormDefaults(event.target.value) }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-slate-50">
                      {isRoomTypesLoading && <option value="">{t("room.createForm.loadingRoomTypes")}</option>}
                      {availableRoomTypes.map((roomType) => <option key={roomType} value={roomType}>{localizedRoomType(roomType)}</option>)}
                    </select>
                  </label>

                  <label className="block text-sm font-semibold text-slate-700">
                    {t("room.buildingLabel")} <span className="text-rose-500">*</span>
                    <select value={createRoomForm.building} onChange={(event) => { const buildingId = event.target.value; setSelectedBuildingId(buildingId); setCreateRoomForm((current) => ({ ...current, building: buildingId, floor: "" })); clearRoomFormErrors("building", "floor", "form"); }} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100">
                      {buildings.map((item) => <option key={item.id} value={item.id}>{localizedBuildingName(item.name)}</option>)}
                    </select>
                    {roomFormErrors.building && <p role="alert" className="mt-1 text-xs font-medium text-rose-600">{roomFormErrors.building}</p>}
                  </label>
                </div>

                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <label className="block text-sm font-semibold text-slate-700">
                    {t("room.createForm.roomNumber")} <span className="text-rose-500">*</span>
                    <input type="text" inputMode="numeric" pattern="[0-9]*" required value={createRoomForm.roomNumber} onChange={(event) => { setCreateRoomForm((current) => ({ ...current, roomNumber: event.target.value.replace(/\D/g, "") })); clearRoomFormErrors("roomNumber", "form"); }} placeholder={t("room.createForm.roomNumberPlaceholder")} aria-invalid={Boolean(roomFormErrors.roomNumber)} aria-describedby={roomFormErrors.roomNumber ? "room-number-error" : undefined} className={`mt-1.5 h-11 w-full rounded-xl border px-3 text-sm font-normal outline-none transition focus:ring-2 ${roomFormErrors.roomNumber ? "border-rose-300 focus:border-rose-400 focus:ring-rose-100" : "border-slate-200 focus:border-blue-400 focus:ring-blue-100"}`} />
                    {roomFormErrors.roomNumber && <p id="room-number-error" role="alert" className="mt-1 text-xs font-medium text-rose-600">{roomFormErrors.roomNumber}</p>}
                  </label>
                  <label className="block text-sm font-semibold text-slate-700">
                    {t("room.createForm.floor")} <span className="text-rose-500">*</span>
                    <select value={createRoomForm.floor} onChange={(event) => { setCreateRoomForm((current) => ({ ...current, floor: event.target.value })); clearRoomFormErrors("floor", "form"); }} disabled={isFloorsLoading || isFloorsFetching || selectedBuildingFloorOptions.length === 0} aria-invalid={Boolean(roomFormErrors.floor)} className={`mt-1.5 h-11 w-full rounded-xl border bg-white px-3 text-sm outline-none transition focus:ring-2 disabled:cursor-not-allowed disabled:bg-slate-50 ${roomFormErrors.floor ? "border-rose-300 focus:border-rose-400 focus:ring-rose-100" : "border-slate-200 focus:border-blue-400 focus:ring-blue-100"}`}>
                      {isFloorsLoading || isFloorsFetching ? <option value="">{t("room.createForm.loadingFloors")}</option> : selectedBuildingFloorOptions.length === 0 ? <option value="">{t("room.createForm.noFloors")}</option> : selectedBuildingFloorOptions.map((item) => (
                        <option key={item.id} value={item.id}>{localizedFloorName(item.name)}</option>
                      ))}
                    </select>
                    {roomFormErrors.floor && <p role="alert" className="mt-1 text-xs font-medium text-rose-600">{roomFormErrors.floor}</p>}
                  </label>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 text-slate-600">2</span>
                  {t("room.createForm.roomDetails")}
                </div>

                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <label className="block text-sm font-semibold text-slate-700">
                    {t("room.area")}
                    <input type="number" min="1" step="0.1" value={createRoomForm.area} disabled className="mt-1.5 h-11 w-full cursor-not-allowed rounded-xl border border-slate-200 bg-slate-100 px-3 text-sm font-normal text-slate-500 outline-none" />
                  </label>

                  <label className="block text-sm font-semibold text-slate-700">
                    {t("room.createForm.standardPrice")}
                    <input type="number" min="1" step="1000" value={standardRoomPrice} disabled className="mt-1.5 h-11 w-full cursor-not-allowed rounded-xl border border-slate-200 bg-slate-100 px-3 text-sm font-normal text-slate-500 outline-none" />
                    <span className="mt-1 block text-xs font-normal text-slate-500">{t("room.createForm.officialPricePerNight", { price: money(officialRoomPrice) })}</span>
                  </label>
                </div>

                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <label className="block text-sm font-semibold text-slate-700">
                    {t("room.createForm.standardCapacity")}
                    <input type="number" min="1" value={createRoomForm.standardCapacity} disabled className="mt-1.5 h-11 w-full cursor-not-allowed rounded-xl border border-slate-200 bg-slate-100 px-3 text-sm text-slate-500 outline-none" />
                    <span className="mt-1 block text-xs font-normal text-slate-400">{t("room.createForm.includedGuests")}</span>
                  </label>
                  <label className="block text-sm font-semibold text-slate-700">
                    {t("room.createForm.maxExtraGuests")}
                    <input type="number" min="0" value={createRoomForm.maxExtraGuests} disabled className="mt-1.5 h-11 w-full cursor-not-allowed rounded-xl border border-slate-200 bg-slate-100 px-3 text-sm text-slate-500 outline-none" />
                    <span className="mt-1 block text-xs font-normal text-slate-400">{t("room.createForm.extraGuestsDescription")}</span>
                  </label>
                </div>

                <div className="mt-4 grid gap-4 rounded-xl border border-amber-100 bg-amber-50/60 p-3 sm:grid-cols-2">
                  <label className="block text-sm font-semibold text-amber-900">
                    {t("room.createForm.extraAdultFee")}
                    <input type="number" min="0" step="1000" value={createRoomForm.extraAdultFee} disabled className="mt-1.5 h-11 w-full cursor-not-allowed rounded-xl border border-amber-200 bg-amber-100 px-3 text-sm font-normal text-slate-500 outline-none" />
                  </label>
                  <label className="block text-sm font-semibold text-amber-900">
                    {t("room.createForm.extraChildFee")}
                    <input type="number" min="0" step="1000" value={createRoomForm.extraChildFee} disabled className="mt-1.5 h-11 w-full cursor-not-allowed rounded-xl border border-amber-200 bg-amber-100 px-3 text-sm font-normal text-slate-500 outline-none" />
                  </label>
                </div>
                {isBranchPoliciesLoading && <p className="mt-2 text-xs font-normal text-blue-600">{t("room.createForm.loadingPolicy")}</p>}
                {isBranchPoliciesError && <p role="alert" className="mt-2 text-xs font-normal text-rose-600">{t("room.createForm.policyError")}</p>}
                {!isBranchPoliciesLoading && !isBranchPoliciesError && !selectedRoomTypePolicy && isRoomTypeDetailLoading && <p className="mt-2 text-xs font-normal text-blue-600">{t("room.createForm.loadingSurcharge")}</p>}
                {!isBranchPoliciesLoading && !isBranchPoliciesError && !selectedRoomTypePolicy && !isRoomTypeDetailLoading && (isRoomTypeDetailError || createRoomForm.extraAdultFee === "" || createRoomForm.extraChildFee === "") && <p role="alert" className="mt-2 text-xs font-normal text-rose-600">{t("room.createForm.missingPolicy")}</p>}

                <div className="mt-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-slate-700">{t("room.createForm.bedType")} <span className="text-rose-500">*</span></p>
                    {isBedTypesLoading && <span className="text-xs font-normal text-blue-600">{t("room.createForm.loading")}</span>}
                  </div>
                  {isBedTypesError ? (
                    <p className="mt-1 text-xs text-rose-600">{t("room.createForm.bedTypesError")}</p>
                  ) : apiBedTypes?.length ? (
                    <div className="mt-2 space-y-2">
                      {apiBedTypes.map((bedType) => {
                        if (bedType.id == null) return null;
                        const selected = createRoomForm.bedConfigurations.find((bed) => Number(bed.bedTypeId) === Number(bedType.id));
                        return (
                          <div key={bedType.id}>
                            <div className="flex items-center gap-3 rounded-xl border border-slate-200 px-3 py-2.5">
                            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
                              <input
                                type="checkbox"
                                checked={Boolean(selected)}
                                onChange={(event) => {
                                  setCreateRoomForm((current) => ({
                                    ...current,
                                    bedConfigurations: event.target.checked
                                      ? [...current.bedConfigurations, { bedTypeId: bedType.id!, quantity: 1 }]
                                      : current.bedConfigurations.filter((bed) => Number(bed.bedTypeId) !== Number(bedType.id)),
                                  }));
                                  clearRoomFormErrors("beds", "bedQuantities", "form");
                                }}
                                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                              />
                              <span className="truncate">{localizedBedTypeName(String(bedType.name ?? bedType.bedTypeName ?? ""))}</span>
                              {bedType.isExtraBed && <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">{t("room.createForm.extraBed")}</span>}
                            </label>
                            {selected && (
                              <label className="flex shrink-0 items-center gap-2 text-xs text-slate-500">
                                {t("room.createForm.quantity")}
                                <input
                                  type="number"
                                  min="1"
                                  step="1"
                                  value={selected.quantity}
                                  aria-label={t("room.createForm.quantityFor", { bedType: localizedBedTypeName(String(bedType.name ?? bedType.bedTypeName ?? "")) })}
                                  onChange={(event) => {
                                    const quantity = Number(event.target.value);
                                    setCreateRoomForm((current) => ({
                                      ...current,
                                      bedConfigurations: current.bedConfigurations.map((bed) =>
                                        Number(bed.bedTypeId) === Number(bedType.id) ? { ...bed, quantity } : bed,
                                      ),
                                    }));
                                    setRoomFormErrors((current) => {
                                      const bedQuantities = { ...current.bedQuantities };
                                      delete bedQuantities[Number(bedType.id)];
                                      return { ...current, bedQuantities, beds: undefined, form: undefined };
                                    });
                                  }}
                                  aria-invalid={Boolean(roomFormErrors.bedQuantities?.[Number(bedType.id)])}
                                  className={`h-9 w-20 rounded-lg border px-2 text-sm text-slate-800 outline-none focus:ring-2 ${roomFormErrors.bedQuantities?.[Number(bedType.id)] ? "border-rose-300 focus:border-rose-400 focus:ring-rose-100" : "border-slate-200 focus:border-blue-400 focus:ring-blue-100"}`}
                                />
                              </label>
                            )}
                            </div>
                            {roomFormErrors.bedQuantities?.[Number(bedType.id)] && <p role="alert" className="ml-1 text-xs font-medium text-rose-600">{roomFormErrors.bedQuantities[Number(bedType.id)]}</p>}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-amber-700">{t("room.createForm.noBedTypes")}</p>
                  )}
                  {roomFormErrors.beds && <p role="alert" className="mt-2 text-xs font-medium text-rose-600">{roomFormErrors.beds}</p>}
                </div>

                <div className="mt-4">
                  <p className="text-sm font-semibold text-slate-700">{t("room.createForm.roomStatus")} <span className="text-rose-500">*</span></p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {isRoomStatusesLoading && <p className="col-span-2 text-xs font-normal text-slate-400">{t("room.createForm.loadingRoomStatuses")}</p>}
                    {isRoomStatusesError && <p className="col-span-2 text-xs font-normal text-rose-600">{t("room.createForm.roomStatusesError")}</p>}
                    {availableRoomStatuses.map((status) => {
                      const active = createRoomForm.status === status;
                      const badge = "bg-blue-50 text-blue-700 border-blue-200";
                      return (
                        <button
                          key={status}
                          type="button"
                          onClick={() => setCreateRoomForm((current) => ({ ...current, status }))}
                          className={`rounded-xl border px-3 py-2 text-sm font-semibold transition ${active ? badge : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"}`}
                        >
                          {localizedRoomStatus(status)}
                        </button>
                      );
                    })}
                  </div>
                </div>
                </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                    <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 text-slate-600">3</span>
                    {t("room.createForm.amenitiesAndServices")} <span className="text-rose-500">*</span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={clearAllAmenities}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100"
                    >
                      {t("room.createForm.deselectAll")}
                    </button>
                  </div>
                </div>

                <div className="relative mt-4 flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                  <Search size={15} className="text-slate-400" />
                  <input
                    value={amenitySearch}
                    onChange={(event) => setAmenitySearch(event.target.value)}
                    placeholder={t("room.searchAmenities")}
                    className="w-full border-0 bg-transparent pr-9 text-sm text-slate-700 outline-none placeholder:text-slate-400"
                  />
                  <ClearSearchButton value={amenitySearch} onClear={() => setAmenitySearch("")} label={t("common.clearSearch")} />
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {filteredAmenityOptions.map((item) => {
                    const checked = createRoomForm.amenities.some((amenity) => normalizeText(amenity) === normalizeText(item.name));
                    return (
                      <label key={item.id} className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 transition hover:border-blue-200 hover:bg-blue-50/40">
                        <input type="checkbox" checked={checked} onChange={() => (checked ? removeAmenity(item.name) : setCreateRoomForm((current) => ({ ...current, amenities: [...current.amenities, item.name] }))) } className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500" />
                        <span title={item.name} className="min-w-0 flex-1 truncate">{item.name}</span>
                        <span className="shrink-0 text-xs font-semibold text-blue-600">{money(item.price)}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 text-slate-600">4</span>
                  {t("room.createForm.descriptionAndImages")} <span className="text-rose-500">*</span>
                </div>

                <textarea value={createRoomForm.description} onChange={(event) => { setCreateRoomForm((current) => ({ ...current, description: event.target.value })); clearRoomFormErrors("description", "form"); }} rows={4} placeholder={t("room.createForm.detailedDescriptionPlaceholder")} aria-invalid={Boolean(roomFormErrors.description)} aria-describedby={roomFormErrors.description ? "room-description-error" : undefined} className={`mt-4 w-full rounded-xl border px-3 py-2.5 text-sm text-slate-700 outline-none transition focus:ring-2 ${roomFormErrors.description ? "border-rose-300 focus:border-rose-400 focus:ring-rose-100" : "border-slate-200 focus:border-blue-400 focus:ring-blue-100"}`} />
                {roomFormErrors.description && <p id="room-description-error" role="alert" className="mt-1 text-xs font-medium text-rose-600">{roomFormErrors.description}</p>}

                <div className="mt-4 rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-4">
                  <label className="flex cursor-pointer items-center justify-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-600 transition hover:bg-slate-50">
                    <Upload size={18} />
                    {t("room.createForm.uploadImage")}
                    <input type="file" multiple accept="image/*" onChange={(event) => addImages(event.target.files)} className="hidden" />
                  </label>
                  <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {createRoomForm.images.length > 0 ? createRoomForm.images.slice(0, 6).map((image, index) => {
                      const isDefault = createRoomForm.defaultImage ? image === createRoomForm.defaultImage : index === 0;
                      return (
                        <div key={`${image}-${index}`} className="group relative overflow-hidden rounded-xl border border-slate-200 bg-white">
                          <img src={image} alt={t("room.createForm.imageAlt")} className="h-24 w-full object-cover" />
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              setCreateRoomForm((current) => ({ ...current, defaultImage: image }));
                            }}
                            className={`absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-full border transition ${
                              isDefault ? "border-amber-300 bg-amber-400 text-white" : "border-white/80 bg-slate-900/65 text-slate-100"
                            }`}
                            aria-label={t("room.createForm.setDefaultImage")}
                          >
                            <Star size={13} fill={isDefault ? "currentColor" : "none"} />
                          </button>
                          <button type="button" onClick={(event) => { event.stopPropagation(); removeImage(image); }} className="absolute left-2 top-2 grid h-7 w-7 place-items-center rounded-full bg-slate-900/70 text-white opacity-0 transition group-hover:opacity-100">
                            <X size={12} />
                          </button>
                        </div>
                      );
                    }) : (
                      <div className="col-span-full rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-400">
                        {t("room.createForm.noImages")}
                      </div>
                    )}
                  </div>
                </div>
                {roomFormErrors.images && <p role="alert" className="mt-1 text-xs font-medium text-rose-600">{roomFormErrors.images}</p>}
              </div>
            </div>

            <div className="space-y-5">
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-[0.18em] text-slate-500">{t("room.createForm.preview")}</p>
                    <h4 className="mt-2 text-xl font-bold text-slate-900">{localizedRoomType(createRoomForm.roomType)}</h4>
                  </div>
                  <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${statusStyle[createRoomForm.status] ?? "bg-emerald-50 text-emerald-700"}`}>
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    {localizedRoomStatus(createRoomForm.status)}
                  </span>
                </div>

                <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-slate-50">
                  {createRoomForm.images.length > 0 ? (
                    <img src={createRoomForm.defaultImage ?? createRoomForm.images[0]} alt={t("room.createForm.imageAlt")} className="h-44 w-full object-cover" />
                  ) : (
                    <div className="grid h-44 place-items-center bg-slate-100 text-sm text-slate-400">
                      {t("room.createForm.noPreviewImage")}
                    </div>
                  )}
                </div>

                <div className="mt-4 space-y-3 text-sm text-slate-600">
                  <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                    <span>{t("room.buildingLabel")}</span>
                    <strong className="font-semibold text-slate-800">{selectedBuildingName}</strong>
                  </div>
                  <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                    <span>{t("room.createForm.floor")}</span>
                    <strong className="font-semibold text-slate-800">{selectedFloorLabel}</strong>
                  </div>
                  <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                    <span>{t("room.area")}</span>
                    <strong className="font-semibold text-slate-800">{createRoomForm.area || 25} m²</strong>
                  </div>
                  <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                    <span>{t("room.createForm.officialPrice")}</span>
                    <strong className="font-semibold text-slate-800">{money(officialRoomPrice)}</strong>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
                    <ImagePlus size={16} />
                  </span>
                  {t("room.createForm.highlights")}
                </div>

                <div className="mt-4 space-y-2 text-sm text-slate-600">
                  {createRoomForm.amenities.slice(0, 5).map((item) => (
                    <div key={item} className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2">
                      <span className="min-w-0 truncate">{item}</span>
                      <span className="ml-3 flex shrink-0 items-center gap-2"><span className="text-xs font-semibold text-blue-600">{money(apiAmenities?.find((amenity) => amenity.name === item)?.price ?? 0)}</span><Check size={15} className="text-emerald-600" /></span>
                    </div>
                  ))}
                  {createRoomForm.amenities.length === 0 && (
                    <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-4 text-center text-sm text-slate-400">{t("room.createForm.noAmenitiesSelected")}</p>
                  )}
                </div>
              </div>
            </div>
          </div>
          </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-white px-5 py-4">
              <button type="button" onClick={resetCreateRoomForm} disabled={isCreatingRoom || isUpdatingRoom} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60">
                <RotateCcw size={15} />{t("room.createForm.reset")}
              </button>
              <button type="button" onClick={closeCreateRoomModal} className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-50">{t("common.cancel")}</button>
              <button type="button" onClick={() => void saveRoom()} disabled={isCreatingRoom || isUpdatingRoom} className="rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-blue-200 transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60">{isCreatingRoom || isUpdatingRoom ? t("room.createForm.saving") : t("room.createRoom")}</button>
            </div>
            </>}
            <div className={roomEntryMode === "file" ? "min-h-0 flex-1 overflow-y-auto p-5" : "hidden"}>
              <BulkImportDialog
                open={showCreateRoom}
                embedded
                visible={roomEntryMode === "file"}
                onOpenChange={(open) => { if (!open) setRoomEntryMode("manual"); }}
                eyebrow={t("room.importDialog.eyebrow")}
                title={t("room.importDialog.roomsTitle")}
                description={t("room.importDialog.roomsDescription")}
                templateLabel={t("room.importDialog.downloadRoomTemplate")}
                onDownloadTemplate={() => {
                  if (isBedTypesLoading) {
                    toast({ title: t("room.importDialog.loadingBedTypesTitle"), description: t("room.importDialog.loadingBedTypesDescription") });
                    return;
                  }
                  if (isBedTypesError) {
                    toast({ variant: "destructive", title: t("room.importDialog.bedTypesErrorTitle"), description: t("room.importDialog.serverRetry") });
                    return;
                  }
                  if (isBuildingsLoading || isHotelFloorsLoading) {
                    toast({ title: t("room.importDialog.loadingBuildingsFloorsTitle"), description: t("room.importDialog.loadingTemplateWait") });
                    return;
                  }
                  if (isBuildingsError || isHotelFloorsError) {
                    toast({ variant: "destructive", title: t("room.importDialog.buildingsFloorsErrorTitle"), description: t("room.importDialog.serverRetry") });
                    return;
                  }
                  try {
                    downloadRoomTemplate(roomImportOptions);
                  } catch (error) {
                    toast({
                      variant: "destructive",
                      title: t("room.importDialog.templateErrorTitle"),
                      description: error instanceof Error ? error.message : t("room.importDialog.unknownError"),
                    });
                  }
                }}
                acceptedFileTypes=".zip,application/zip"
                fileLabel={t("room.importDialog.roomZipLabel")}
                validateFile={(file) => file.name.toLocaleLowerCase() === "dulieuphong.zip" ? null : t("room.importDialog.roomZipValidation")}
                instructions={
                  <>
                    <p className="font-bold">{t("room.importDialog.zipStructure")}</p>
                    <pre className="my-2 overflow-x-auto rounded-lg bg-amber-100/70 p-3 font-mono text-xs leading-5 text-amber-950">{`dulieuphong.zip
└── dulieuphong/
    ├── phong.xlsx
    └── images/
          ├── 101-1.jpg
          ├── 101-2.jpg
          ├── 101-3.jpg
          └── 101-4.jpg`}</pre>
                    <p>{t("room.importDialog.roomInstructionsTypes")}</p>
                    <p className="mt-2">{t("room.importDialog.roomInstructionsBeds")}</p>
                    <p className="mt-2">{t("room.importDialog.roomInstructionsImages")}</p>
                    <p className="mt-2">{t("room.importDialog.roomInstructionsArchive")}</p>
                  </>
                }
                uploadLabel={t("room.importDialog.importRooms")}
                progress={roomImportUploadProgress || undefined}
                onUpload={importRoomsFromFile}
              />
            </div>
        </div>
      </div>
    )}
    {showCreateRoom && editingRoomId && (
      <RoomEditForm
        draft={{
          roomNumber: createRoomForm.roomNumber,
          roomType: roomTypeValues[createRoomForm.roomType] ?? createRoomForm.roomType,
          floorId: createRoomForm.floor,
          roomStatus: statusValues[createRoomForm.status] ?? createRoomForm.status,
          area: createRoomForm.area,
          basePrice: String(rooms.find((room) => room.id === editingRoomId)?.price ?? ""),
          standardCapacity: createRoomForm.standardCapacity,
          maxExtraGuests: createRoomForm.maxExtraGuests,
          extraAdultFee: createRoomForm.extraAdultFee,
          extraChildFee: createRoomForm.extraChildFee,
          images: createRoomForm.images,
          defaultImageIndex: Math.max(0, createRoomForm.images.indexOf(createRoomForm.defaultImage ?? "")),
          amenityIds: createRoomForm.amenities
            .map((name) => amenityCatalog.find((amenity) => amenity.name === name)?.id)
            .filter((id): id is number => id !== undefined),
          beds: createRoomForm.bedConfigurations,
        }}
        onDraftChange={(draft: RoomEditDraft) => {
          clearRoomFormErrors("form");
          const floorOption = hotelFloorOptions.find((item) => item.id === draft.floorId);
          setSelectedBuildingId(floorOption?.buildingId ?? createRoomForm.building);
          setCreateRoomForm((current) => ({
            ...current,
            roomNumber: draft.roomNumber,
            roomType: roomTypeLabel(draft.roomType),
            building: floorOption?.buildingId ?? current.building,
            floor: draft.floorId,
            status: statusLabel(rooms.find((item) => item.id === editingRoomId)?.status ?? draft.roomStatus),
            area: draft.area,
            standardCapacity: draft.standardCapacity,
            maxExtraGuests: draft.maxExtraGuests,
            extraAdultFee: draft.extraAdultFee,
            extraChildFee: draft.extraChildFee,
            images: draft.images,
            defaultImage: draft.images[draft.defaultImageIndex] ?? null,
            amenities: draft.amenityIds
              .map((id) => amenityCatalog.find((amenity) => amenity.id === id)?.name)
              .filter((name): name is string => Boolean(name)),
            bedConfigurations: draft.beds.map((bed) => ({
              ...bed,
              name: apiBedTypes?.find((item) => Number(item.id) === bed.bedTypeId)?.name
                ?? apiBedTypes?.find((item) => Number(item.id) === bed.bedTypeId)?.bedTypeName,
            })),
          }));
        }}
        buildings={buildings.map((item) => ({ value: item.id, label: localizedBuildingName(item.name) }))}
        floors={hotelFloorOptions.map((item) => ({
          value: item.id,
          label: t("room.floorOption", { floor: item.name.replace(/^Tầng\s*/i, "") }),
          buildingId: item.buildingId,
        }))}
        roomTypes={availableRoomTypes.map((label) => ({
          value: roomTypeValues[label] ?? label,
          label: localizedRoomType(label),
        }))}
        roomStatuses={availableRoomStatuses.map((label) => ({
          value: statusValues[label] ?? label,
          label: localizedRoomStatus(label),
        }))}
        amenities={amenityCatalog.map((amenity) => ({
          id: amenity.id,
          name: localizedAmenityName(amenity.name),
          price: amenity.price,
        }))}
        bedTypes={(apiBedTypes ?? [])
          .filter((item) => item.id != null)
          .map((item) => ({
            id: Number(item.id),
            name: localizedBedTypeName(String(item.name ?? item.bedTypeName ?? `Loại giường ${item.id}`)),
            isExtraBed: item.isExtraBed,
          }))}
        imageFiles={roomImageFiles}
        onImageFilesChange={(files) => { setRoomImageFiles(files); clearRoomFormErrors("images", "form"); }}
        isSaving={isUpdatingRoom}
        error={roomFormErrors.form ?? ""}
        onSave={() => void saveRoom()}
        onCancel={closeCreateRoomModal}
      />
    )}
    {galleryRoom && <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/75 p-4" onMouseDown={() => setGalleryRoom(null)}><div className="w-full max-w-4xl rounded-2xl bg-white p-4 shadow-2xl sm:p-5" onMouseDown={(event) => event.stopPropagation()}><div className="flex items-center justify-between"><div><p className="text-xs font-semibold uppercase tracking-wider text-blue-600">{t("room.gallery")}</p><h3 className="mt-1 text-lg font-bold text-slate-900">{t("room.roomLabel")} {galleryRoom.id} · {localizedRoomType(galleryRoom.name)}</h3></div><button type="button" onClick={() => setGalleryRoom(null)} className="text-2xl leading-none text-slate-400 hover:text-slate-700" aria-label={t("common.close")}>×</button></div><div className="relative mt-4 overflow-hidden rounded-xl bg-slate-100"><img src={galleryRoom.images[galleryIndex]} alt={t("room.editForm.roomImageAlt", { count: galleryIndex + 1 })} className="h-[min(52vh,420px)] w-full object-cover" /><button type="button" onClick={() => setGalleryIndex((galleryIndex - 1 + galleryRoom.images.length) % galleryRoom.images.length)} className="absolute left-3 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-xl text-slate-700 shadow-md" aria-label={t("common.previousPage")}>‹</button><button type="button" onClick={() => setGalleryIndex((galleryIndex + 1) % galleryRoom.images.length)} className="absolute right-3 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-xl text-slate-700 shadow-md" aria-label={t("common.nextPage")}>›</button></div><div className="mt-3 grid grid-cols-4 gap-2">{galleryRoom.images.map((image, index) => <button type="button" key={image} onClick={() => setGalleryIndex(index)} className={`overflow-hidden rounded-lg border-2 ${galleryIndex === index ? "border-blue-600" : "border-transparent"}`}><img src={image} alt={t("room.editForm.roomImageAlt", { count: index + 1 })} className="h-16 w-full object-cover" /></button>)}</div></div></div>}
    {assignmentRoom && <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/30 p-4" onMouseDown={() => setAssignmentRoom(null)}><div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl" onMouseDown={(event) => event.stopPropagation()}><div className="flex items-start justify-between"><div><p className="text-xs font-semibold uppercase tracking-wider text-amber-600">{t("frontDesk.cleaningAssignment")}</p><h3 className="mt-1 text-lg font-bold text-slate-900">{t("room.roomLabel")} {assignmentRoom.id} · {localizedRoomType(assignmentRoom.name)}</h3><p className="mt-1 text-sm text-slate-500">{t("frontDesk.cleaningDescription")}</p></div><button type="button" onClick={() => setAssignmentRoom(null)} className="text-2xl leading-none text-slate-400 hover:text-slate-700" aria-label={t("common.close")}>×</button></div><div className="mt-5 space-y-2">{employees.map((employee) => <button type="button" key={employee} onClick={() => { updateRoom(assignmentRoom.id, { cleaner: employee, status: "Đang dọn" }); setAssignmentRoom(null); }} className="flex w-full items-center gap-3 rounded-xl border border-slate-200 p-3 text-left transition hover:border-amber-300 hover:bg-amber-50"><span className="grid h-9 w-9 place-items-center rounded-full bg-amber-100 text-xs font-bold text-amber-700">{employee.split(" ").map((part) => part[0]).slice(-2).join("")}</span><span><span className="block text-sm font-semibold text-slate-800">{employee}</span><span className="mt-0.5 block text-xs text-slate-500">Housekeeping · {t("room.housekeepingReady")}</span></span></button>)}</div><button type="button" onClick={() => setAssignmentRoom(null)} className="mt-5 w-full rounded-lg border border-slate-200 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50">{t("common.cancel")}</button></div></div>}
  </section>;
}
