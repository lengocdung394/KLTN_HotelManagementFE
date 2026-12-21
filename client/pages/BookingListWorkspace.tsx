import {
  AlertCircle,
  Banknote,
  CalendarDays,
  Check,
  CreditCard,
  Columns3,
  Eye,
  Pencil,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "@/components/ui/use-toast";
import ClearSearchButton from "../components/ClearSearchButton";
import DatePickerPopover from "../components/DatePickerPopover";
import FilterSelect from "../components/FilterSelect";
import FilterResultStatus from "../components/FilterResultStatus";
import SearchableFilter from "../components/SearchableFilter";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import BankSelectionField from "../components/BankSelectionField";
import {
  useGetBookingsByHotelQuery,
  useUpdateBookingMutation,
  type BookingListItem,
  type BookingUpdateRequest,
} from "../services/bookingApi";
import { useCreatePaymentQrMutation, useGetPaymentStatusQuery, usePayWithCashMutation } from "../services/paymentApi";
import { useGetCurrentBranchSettingsQuery } from "../services/branchHotelApi";
import { useGetAllServicesQuery } from "../services/serviceApi";
import { useCancelBookingByStaffMutation, useGetBookingCancellationPreviewQuery } from "../services/managementBookingApi";
import { useAppDispatch, useAppSelector } from "../store/hooks";
import ListPagination from "../components/ListPagination";
import { bindHotelSocketEvents } from "../lib/socket";
import { getBookingSurchargeBreakdown, getBookingTotalFromBreakdown, roundVndAmount } from "../lib/bookingPricing";
import { baseApi } from "../services/baseApi";
import i18n, { localizedText } from "../i18n";
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover";
import { formatVnd } from "../lib/currency";
import { localizeRefundErrorMessage } from "../lib/refundErrors";
import { editActionButtonClassName } from "../lib/actionButtonStyles";

const BOOKING_TABLE_COLUMNS = [
  { id: "booking", label: ["Booking", "Booking"] },
  { id: "date", label: ["Ngày booking", "Booking date"] },
  { id: "customer", label: ["Khách hàng", "Guest"] },
  { id: "room", label: ["Tiền phòng", "Room"] },
  { id: "services", label: ["Tiền dịch vụ", "Services"] },
  { id: "discount", label: ["Giảm giá", "Discount"] },
  { id: "collected", label: ["Đã thu", "Collected"] },
  { id: "refunded", label: ["Đã hoàn", "Refunded"] },
  { id: "balance", label: ["Còn thiếu", "Balance"] },
  { id: "total", label: ["Tổng bill", "Total"] },
  { id: "status", label: ["Trạng thái", "Status"] },
  { id: "actions", label: ["Thao tác", "Actions"] },
] as const;
type BookingTableColumnId = (typeof BOOKING_TABLE_COLUMNS)[number]["id"];

const valueOf = (item: BookingListItem, keys: string[]) => {
  if (!item || typeof item !== "object") return undefined;
  const normalizedMap = new Map<string, unknown>();
  Object.entries(item).forEach(([key, value]) => {
    normalizedMap.set(String(key).toLowerCase(), value);
  });

  for (const key of keys) {
    const directValue = item[key];
    if (directValue !== undefined && directValue !== null && directValue !== "") return directValue;

    const normalizedValue = normalizedMap.get(String(key).toLowerCase());
    if (normalizedValue !== undefined && normalizedValue !== null && normalizedValue !== "") return normalizedValue;
  }

  return undefined;
};

const textOf = (item: BookingListItem, keys: string[], fallback = "-") =>
  String(valueOf(item, keys) ?? fallback);

const parseDateFilterValue = (value: string) => {
  if (!value) return undefined;
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
};

const formatDateFilterValue = (date: Date | undefined) => date
  ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
  : "";

const bookingAmount = (item: BookingListItem, keys: string[], fallback = 0) => {
  const value = valueOf(item, keys);
  const numericValue = Number(String(value ?? "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(numericValue) ? numericValue : fallback;
};

const money = (value: unknown) => {
  const numericValue = Number(String(value ?? "").replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(numericValue)) return "-";
  return formatVnd(numericValue, i18n.language);
};

const refundMoney = (value: unknown) => {
  const numericValue = Number(String(value ?? "").replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(numericValue)) return "-";
  return formatVnd(numericValue, i18n.language);
};

const bookingId = (booking: BookingListItem) => textOf(booking, ["bookingId", "orderId", "id"]);

const bookingTotalIncludingSurcharges = (booking: BookingListItem) => {
  const storedTotal = bookingAmount(booking, ["finalAmount", "totalAmount"]);
  const details = Array.isArray(booking.bookingDetails) ? booking.bookingDetails : [];
  const activeDetails = details.filter((detail) => !isCancelledBookingDetail(detail));
  const { earlyCheckinFeeTotal, lateCheckoutFeeTotal, otherSurchargesTotal } = getBookingSurchargeBreakdown(details);
  const detailSurchargeTotal = earlyCheckinFeeTotal + lateCheckoutFeeTotal + otherSurchargesTotal;
  const roomTotal = bookingAmount(booking, ["roomTotal"], Number.NaN);
  const serviceTotal = bookingAmount(booking, ["serviceTotal"], Number.NaN);
  const detailRoomTotal = activeDetails.reduce((total, detail) => {
    const subtotal = Number(detail.roomSubTotal ?? detail.roomSubtotal);
    return total + (Number.isFinite(subtotal) ? subtotal : 0);
  }, 0);
  const hasDetailRoomTotals = activeDetails.length > 0 && activeDetails.every((detail) =>
    Number.isFinite(Number(detail.roomSubTotal ?? detail.roomSubtotal)),
  );
  const detailServiceTotal = activeDetails.reduce((total, detail) => total + bookingServices(detail).reduce((serviceTotal, service) => {
    const quantity = Number(service.quantity ?? service.amount ?? 1);
    const price = Number(service.price ?? 0);
    const subtotal = service.subTotal == null ? Number.NaN : Number(service.subTotal);
    return serviceTotal + (Number.isFinite(subtotal) ? subtotal : Number.isFinite(price * quantity) ? price * quantity : 0);
  }, 0), 0);
  const explicitDiscounts = [
    bookingAmount(booking, ["discountRoomAmount", "roomDiscountAmount"], 0),
    bookingAmount(booking, ["discountServiceAmount", "serviceDiscountAmount"], 0),
    bookingAmount(booking, ["discountAmountTotal", "totalDiscountAmount"], 0),
  ].reduce((total, discount) => total + discount, 0);
  const totalDiscount = explicitDiscounts > 0
    ? explicitDiscounts
    : bookingAmount(booking, ["discountTotal"], 0);

  if (Number.isFinite(roomTotal) && Number.isFinite(serviceTotal)) {
    return getBookingTotalFromBreakdown({
      storedTotal,
      roomTotal,
      serviceTotal,
      surchargeTotal: detailSurchargeTotal,
      discountTotal: totalDiscount,
    });
  }

  if (hasDetailRoomTotals) {
    return getBookingTotalFromBreakdown({
      storedTotal,
      roomTotal: detailRoomTotal,
      serviceTotal: detailServiceTotal,
      surchargeTotal: detailSurchargeTotal,
      discountTotal: totalDiscount,
    });
  }

  const storedSurchargeTotal = bookingAmount(booking, ["surchargeTotalAmount"], 0);
  return roundVndAmount(storedTotal + Math.max(0, detailSurchargeTotal - storedSurchargeTotal));
};

const parseServerDate = (value: unknown): Date | null => {
  if (!value) return null;
  const timestamp = String(value).trim();
  if (!timestamp) return null;
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp);
  const normalized = timestamp.includes("T") || !timestamp.includes(" ")
    ? timestamp
    : timestamp.replace(" ", "T");
  const date = new Date(hasTimezone ? normalized : `${normalized}+07:00`);
  return Number.isNaN(date.getTime()) ? null : date;
};

const formatDate = (value: unknown) => {
  if (!value) return "-";
  const date = parseServerDate(value);
  return date
    ? date.toLocaleString(i18n.language.startsWith("en") ? "en-US" : "vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })
    : String(value);
};

const formatServerTimestamp = formatDate;

const isCancelledService = (service: Record<string, unknown>) => {
  const status = String(
    service.status
    ?? service.serviceStatus
    ?? service.bookingServiceStatus
    ?? service.state
    ?? "",
  ).trim().toUpperCase();
  const statusIsCancelled = status.includes("CANCEL") || status.includes("HỦY") || status.includes("HUY");
  const cancellationFlag = [
    service.isCancelled,
    service.isCanceled,
    service.cancelled,
    service.canceled,
    service.isDeleted,
    service.deleted,
  ].some((value) => value === true || String(value).toLowerCase() === "true");
  const hasCancellationDate = Boolean(service.cancelledAt ?? service.canceledAt ?? service.cancellationDate);
  const quantity = Number(service.quantity ?? service.amount);

  return statusIsCancelled || cancellationFlag || hasCancellationDate || (Number.isFinite(quantity) && quantity <= 0);
};

const isCancelledBookingDetail = (detail: Record<string, unknown>) =>
  String(detail.bookingStatusType ?? detail.bookingDetailStatus ?? detail.status ?? "").trim().toUpperCase() === "CANCELLED";

const isCancelledBooking = (booking: Partial<Record<string, unknown>> | null | undefined) => {
  if (!booking) return false;

  const status = String(
    booking.bookingStatus
    ?? booking.status
    ?? booking.bookingState
    ?? "",
  ).trim().toUpperCase();

  return (
    status === "CANCELLED"
    || status === "CANCELED"
    || status.includes("CANCEL")
    || status.includes("HỦY")
    || status.includes("HUY")
  );
};

const cancellationStatusLabel = (booking: BookingListItem) => {
  const status = String(booking.bookingStatus ?? "").trim().toUpperCase();
  if (status === "CANCELLED_PAYMENT_TIMEOUT") return localizedText("Hết hạn thanh toán", "Payment timed out");
  if (status === "CANCELLED_BY_CUSTOMER") return localizedText("Khách hàng hủy", "Cancelled by guest");
  if (status === "CANCELLED_BY_STAFF") return localizedText("Nhân viên hủy", "Cancelled by staff");

  const reason = String(booking.cancellationReason ?? "").toLowerCase();
  if (reason.includes("quá thời gian") || reason.includes("timeout")) {
    return localizedText("Hết hạn thanh toán", "Payment timed out");
  }
  return "";
};

const bookingStatusLabel = (bookingOrStatus: BookingListItem | string) => {
  const booking = typeof bookingOrStatus === "string" ? null : bookingOrStatus;
  const status = typeof bookingOrStatus === "string"
    ? bookingOrStatus.trim().toUpperCase()
    : String(booking.bookingStatus ?? booking.status ?? "").trim().toUpperCase();
  const cancellationLabel = booking ? cancellationStatusLabel(booking) : "";
  if (cancellationLabel) return cancellationLabel;

  const labels: Record<string, [string, string]> = {
    PENDING: ["Đang chờ", "Pending"],
    CONFIRMED: ["Đã xác nhận", "Confirmed"],
    IN_HOUSE: ["Đang lưu trú", "In house"],
    CHECKED_IN: ["Đã nhận phòng", "Checked in"],
    CHECKED_OUT: ["Đã trả phòng", "Checked out"],
    PAID: ["Đã thanh toán", "Paid"],
    CANCELLED: ["Đã hủy", "Cancelled"],
    CANCELED: ["Đã hủy", "Cancelled"],
    CANCELLED_BY_CUSTOMER: ["Khách hàng hủy", "Cancelled by guest"],
    CANCELLED_BY_STAFF: ["Nhân viên hủy", "Cancelled by staff"],
    CANCELLED_PAYMENT_TIMEOUT: ["Hết hạn thanh toán", "Payment timed out"],
    COMPLETED: ["Hoàn thành", "Completed"],
  };
  const label = labels[status];
  return label ? localizedText(...label) : status.replace(/_/g, " ").toLowerCase();
};

const isCheckedOutBooking = (booking: Partial<Record<string, unknown>> | null | undefined) => {
  if (!booking) return false;
  const status = String(booking.bookingStatus ?? booking.status ?? "").trim().toUpperCase();
  if (status === "COMPLETED") return true;
  const details = Array.isArray(booking.bookingDetails) ? booking.bookingDetails : [];
  const activeDetails = details.filter((detail) => {
    if (!detail || typeof detail !== "object") return false;
    const detailStatus = String(
      (detail as Record<string, unknown>).bookingDetailStatus
      ?? (detail as Record<string, unknown>).bookingStatusType
      ?? (detail as Record<string, unknown>).status
      ?? "",
    ).toUpperCase();
    return detailStatus !== "CANCELLED" && !isCancelledBookingDetail(detail as Record<string, unknown>);
  });
  return activeDetails.length > 0 && activeDetails.every((detail) =>
    String((detail as Record<string, unknown>).bookingDetailStatus ?? (detail as Record<string, unknown>).status ?? "").toUpperCase() === "CHECKED_OUT",
  );
};

const bookingServices = (detail: Record<string, unknown>) => {
  const serviceFields = [
    detail.bookingServiceResponsesForHotels,
    detail.bookingServiceResponseForHotels,
    detail.bookingServiceResponseForHotel,
    detail.bookingServiceResponsForHotels,
    detail.bookingServiceDetails,
    detail.serviceRequests,
    detail.serviceResponses,
    detail.services,
  ];
  const namedServices = serviceFields.find((services) => Array.isArray(services) && services.length > 0)
    ?? serviceFields.find(Array.isArray);
  const detectedServices = Object.entries(detail).find(([key, value]) =>
    Array.isArray(value) && key.toLowerCase().includes("service"),
  )?.[1];
  const services = namedServices ?? detectedServices;
  return ((services ?? []) as Record<string, unknown>[]).filter((service) => !isCancelledService(service));
};

export default function BookingListWorkspace() {
  useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const hotelId = useAppSelector((state) => state.auth.hotelId);
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [dateSort, setDateSort] = useState<"desc" | "asc">("desc");
  const [isManuallyRefreshingBookings, setIsManuallyRefreshingBookings] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [visibleColumns, setVisibleColumns] = useState<Record<BookingTableColumnId, boolean>>({
    booking: true,
    date: false,
    customer: true,
    room: true,
    services: true,
    discount: false,
    collected: false,
    refunded: false,
    balance: true,
    total: true,
    status: true,
    actions: true,
  });

  // Modal states
  const [selectedBooking, setSelectedBooking] = useState<BookingListItem | null>(null);
  const [editingBooking, setEditingBooking] = useState<BookingListItem | null>(null);
  const [showQrModal, setShowQrModal] = useState(false);
  const [showCancelConfirmation, setShowCancelConfirmation] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelRefundMethod, setCancelRefundMethod] = useState<"CASH" | "BANK">("BANK");
  const [cashRefundConfirmed, setCashRefundConfirmed] = useState(false);
  const [cancelRefundEmail, setCancelRefundEmail] = useState("");
  const [cancelBankDetails, setCancelBankDetails] = useState({
    bankName: "",
    bankCode: "",
    bankAccountName: "",
    bankAccountNumber: "",
  });
  const [cancelError, setCancelError] = useState("");
  const [cancelFeedback, setCancelFeedback] = useState("");

  // Edit form state
  const [editCustomerName, setEditCustomerName] = useState("");
  const [editBookingStatus, setEditBookingStatus] = useState("");
  const [editBookingChannel, setEditBookingChannel] = useState("");
  const [editRoomTotal, setEditRoomTotal] = useState<number | string>(0);
  const [editServiceTotal, setEditServiceTotal] = useState<number | string>(0);
  const [editDiscountTotal, setEditDiscountTotal] = useState<number | string>(0);
  const [editNotes, setEditNotes] = useState("");
  const [editSuccess, setEditSuccess] = useState("");
  const [editError, setEditError] = useState("");
  // Payment states
  const [paymentMethod, setPaymentMethod] = useState<"bank" | "cash" | "">("bank");
  const [cashAmountPaid, setCashAmountPaid] = useState("");
  const [cashAmountTouched, setCashAmountTouched] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [paymentQrValue, setPaymentQrValue] = useState<string | null>(null);
  const [qrSecondsLeft, setQrSecondsLeft] = useState(0);
  const [qrExpiresAt, setQrExpiresAt] = useState<number | null>(null);
  const [paymentReturn, setPaymentReturn] = useState<{ orderId: string; startedAt: number } | null>(null);
  const [paymentError, setPaymentError] = useState("");
  const [paymentSuccess, setPaymentSuccess] = useState("");
  const [cashChangeAmount, setCashChangeAmount] = useState<number | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const handleCopy = (text: string, fieldName: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedField(fieldName);
    setTimeout(() => setCopiedField(null), 1500);
  };

  // Local overrides for optimistic / updated state
  const [localOverrides, setLocalOverrides] = useState<Record<string, Partial<BookingListItem>>>({});

  // RTK Query hooks
  const [createPaymentQr, { isLoading: isCreatingQr }] = useCreatePaymentQrMutation();
  const [payWithCash, { isLoading: isPayingCash }] = usePayWithCashMutation();
  const paymentStatusOrderId = paymentReturn?.orderId ?? selectedBooking?.orderId ?? selectedBooking?.bookingId ?? "";
  const isVerifyingPaymentReturn = Boolean(paymentReturn && Date.now() - paymentReturn.startedAt < 120000);
  const { currentData: paymentStatus } = useGetPaymentStatusQuery(paymentStatusOrderId, {
    skip: (!showQrModal && !isVerifyingPaymentReturn) || !paymentStatusOrderId,
    pollingInterval: showQrModal ? 5000 : isVerifyingPaymentReturn ? 3000 : 0,
    refetchOnMountOrArgChange: true,
  });
  const [updateBookingApi, { isLoading: isUpdatingBooking }] = useUpdateBookingMutation();
  const [cancelBookingByStaff, { isLoading: isCancellingBooking }] = useCancelBookingByStaffMutation();
  const {
    currentData: cancellationPreviewResponse,
    isLoading: isLoadingCancellationPreview,
    isFetching: isFetchingCancellationPreview,
    isError: isCancellationPreviewError,
    refetch: refetchCancellationPreview,
  } = useGetBookingCancellationPreviewQuery(
    selectedBooking ? bookingId(selectedBooking) : "",
    { skip: !showCancelConfirmation || !selectedBooking, refetchOnMountOrArgChange: true },
  );
  const cancellationPreview = cancellationPreviewResponse?.result;

  useEffect(() => {
    setCashRefundConfirmed(false);
  }, [cancellationPreview?.refundAmount]);
  const paymentRequestInFlight = useRef(false);
  const bookingUpdateInFlight = useRef(false);
  const paymentSectionRef = useRef<HTMLDivElement>(null);
  const focusPaymentAfterRedirect = useRef(false);
  const checkoutReturnTarget = useRef<{
    path: string;
    bookingId: string;
    detailIds: string[];
    mode: "single" | "group";
  } | null>(null);
  const {
    currentData: fetchedBookings = [],
    isLoading,
    isFetching,
    isError,
    refetch,
  } = useGetBookingsByHotelQuery(Number(hotelId), {
    skip: !hotelId || Number.isNaN(Number(hotelId)),
    pollingInterval: 60000,
  });
  const { data: branchSettings } = useGetCurrentBranchSettingsQuery(undefined, {
    skip: !hotelId || Number.isNaN(Number(hotelId)),
  });
  const branchTimeoutMinutes = branchSettings?.paymentTimeoutMinutes ?? 5;
  const { data: hotelServices = [] } = useGetAllServicesQuery(
    hotelId ? { hotelId: Number(hotelId), activeOnly: true } : { activeOnly: true },
  );

  useEffect(() => {
    if (!hotelId) return;

    return bindHotelSocketEvents({
      onRoomMatrixUpdated: () => {
        dispatch(baseApi.util.invalidateTags(["Booking"]));
      },
      onNewBookingNotification: () => {
        dispatch(baseApi.util.invalidateTags(["Booking"]));
      },
      onBookingStateUpdated: () => {
        dispatch(baseApi.util.invalidateTags(["Booking"]));
      },
    });
  }, [dispatch, hotelId]);

  // Merge API bookings with local overrides
  const bookings = useMemo(
    () => fetchedBookings.filter((b) => Boolean(b) && typeof b === "object").map((b) => {
      const id = bookingId(b);
      return localOverrides[id] ? { ...b, ...localOverrides[id] } : b;
    }),
    [fetchedBookings, localOverrides],
  );

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const paymentStatus = params.get("paymentStatus");
    const orderId = params.get("orderId");
    if (!paymentStatus || !orderId || isLoading) return;
    if (paymentStatus !== "cancelled") {
      setPaymentReturn({ orderId, startedAt: Date.now() });
    }

    const targetBooking = bookings.find((booking) =>
      String(booking.orderId ?? "") === orderId || bookingId(booking) === orderId,
    );
    if (targetBooking) setSelectedBooking(targetBooking);

    toast({
      title: paymentStatus === "cancelled"
        ? localizedText("Đã hủy thanh toán", "Payment cancelled")
        : localizedText("Đã quay lại từ PayOS", "Returned from PayOS"),
      description: paymentStatus === "cancelled"
        ? localizedText(
            `Booking vẫn được giữ đến hết thời hạn ${branchTimeoutMinutes} phút.`,
            `The booking remains on hold until its ${branchTimeoutMinutes}-minute deadline.`,
          )
        : localizedText("Đang kiểm tra trạng thái giao dịch với PayOS.", "Checking the transaction status with PayOS."),
    });

    params.delete("paymentStatus");
    params.delete("orderId");
    navigate({ pathname: location.pathname, search: params.toString() }, { replace: true });
    if (paymentStatus !== "cancelled") dispatch(baseApi.util.invalidateTags(["Booking"]));
  }, [bookings, dispatch, isLoading, location.pathname, location.search, navigate]);

  useEffect(() => {
    if (!paymentReturn || !paymentStatus) return;

    const isTerminalGatewayStatus = ["CANCELLED", "EXPIRED", "FAILED"].includes(
      String(paymentStatus.gatewayStatus ?? "").toUpperCase(),
    );
    if (paymentStatus.isPaid || paymentStatus.bookingStatus?.startsWith("CANCELLED") || isTerminalGatewayStatus) {
      setPaymentReturn(null);
      dispatch(baseApi.util.invalidateTags(["Booking"]));
    }
  }, [dispatch, paymentReturn, paymentStatus]);

  useEffect(() => {
    if (!paymentReturn) return;
    const remainingMs = 120000 - (Date.now() - paymentReturn.startedAt);
    if (remainingMs <= 0) {
      setPaymentReturn(null);
      return;
    }
    const timeoutId = window.setTimeout(() => setPaymentReturn(null), remainingMs);
    return () => window.clearTimeout(timeoutId);
  }, [paymentReturn]);

  useEffect(() => {
    if (!selectedBooking) return;
    const latestBooking = bookings.find((booking) => bookingId(booking) === bookingId(selectedBooking));
    if (latestBooking && latestBooking !== selectedBooking) {
      setSelectedBooking(latestBooking);
    }
  }, [bookings, selectedBooking]);

  useEffect(() => {
    const locationState = location.state;
    const returnState = locationState && typeof locationState === "object"
      ? (locationState as { checkoutReturn?: unknown }).checkoutReturn
      : undefined;
    if (returnState && typeof returnState === "object") {
      const target = returnState as { path?: unknown; bookingId?: unknown; detailIds?: unknown; mode?: unknown };
      if (typeof target.path === "string" && target.path.startsWith("/check-in-out?") && typeof target.bookingId === "string") {
        checkoutReturnTarget.current = {
          path: target.path,
          bookingId: target.bookingId,
          detailIds: Array.isArray(target.detailIds)
            ? target.detailIds.filter((id): id is string => typeof id === "string")
            : [],
          mode: target.mode === "group" ? "group" : "single",
        };
      }
    }
    const targetBookingId = locationState && typeof locationState === "object"
      ? (locationState as { checkoutPaymentBookingId?: unknown }).checkoutPaymentBookingId
      : undefined;
    if (typeof targetBookingId !== "string" || !targetBookingId || isLoading) return;

    const targetBooking = bookings.find((booking) => bookingId(booking) === targetBookingId);
    if (targetBooking) {
      focusPaymentAfterRedirect.current = true;
      setSelectedBooking(targetBooking);
    } else {
      toast({
        variant: "destructive",
        title: localizedText("Không tìm thấy booking", "Booking not found"),
        description: localizedText("Vui lòng tìm booking cần thanh toán trong danh sách.", "Find the booking to pay in the list."),
      });
    }
    navigate(location.pathname, { replace: true, state: null });
  }, [bookings, isLoading, location.pathname, location.state, navigate]);

  const returnToCheckout = () => {
    const target = checkoutReturnTarget.current;
    if (!target) return;
    navigate(target.path, {
      state: {
        resumeCheckout: {
          bookingId: target.bookingId,
          detailIds: target.detailIds,
          mode: target.mode,
        },
      },
    });
  };

  const normalizedSearch = search.trim().toLowerCase();
  const hasActiveFilters = Boolean(search.trim() || dateFrom || dateTo || statusFilter !== "ALL");
  const statusOptions = [...new Set([...bookings
    .map((booking) => String(booking.bookingStatus ?? booking.status ?? "").trim().toUpperCase())
    .filter(Boolean),
    "IN_HOUSE",
    "COMPLETED",
    "CANCELLED_BY_CUSTOMER",
  ])].sort();
  const statusFilterOptions = [
    { value: "ALL", label: localizedText("Tất cả trạng thái", "All statuses") },
    { value: "__CANCELLED__", label: localizedText("Tất cả booking đã hủy", "All cancelled bookings") },
    ...statusOptions.map((status) => ({ value: status, label: bookingStatusLabel(status) })),
  ];
  const filteredBookings = bookings.filter((booking) => {
    const matchesSearch = JSON.stringify(booking).toLowerCase().includes(normalizedSearch);
    const bookingStatus = String(booking.bookingStatus ?? booking.status ?? "").trim().toUpperCase();
    const matchesStatus = statusFilter === "ALL"
      || (statusFilter === "__CANCELLED__" ? isCancelledBooking(booking) : bookingStatus === statusFilter);
    const bookingDate = booking.createdAt ? new Date(String(booking.createdAt)) : null;
    if (!matchesSearch || !matchesStatus || !bookingDate || Number.isNaN(bookingDate.getTime())) {
      return matchesSearch && matchesStatus && !dateFrom && !dateTo;
    }
    const day = new Date(bookingDate.getFullYear(), bookingDate.getMonth(), bookingDate.getDate());
    const from = dateFrom ? new Date(`${dateFrom}T00:00:00`) : null;
    const to = dateTo ? new Date(`${dateTo}T23:59:59.999`) : null;
    return (!from || day >= from) && (!to || day <= to);
  });
  const sortedBookings = [...filteredBookings].sort((first, second) => {
    const firstTime = first.createdAt ? new Date(String(first.createdAt)).getTime() : 0;
    const secondTime = second.createdAt ? new Date(String(second.createdAt)).getTime() : 0;
    return dateSort === "asc" ? firstTime - secondTime : secondTime - firstTime;
  });

  const totalPages = Math.max(1, Math.ceil(sortedBookings.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedBookings = sortedBookings.slice((safePage - 1) * pageSize, safePage * pageSize);
  const shownBookingColumns = BOOKING_TABLE_COLUMNS.filter((column) => visibleColumns[column.id]);
  const isBookingListLoading = isLoading && fetchedBookings.length === 0;
  const isRefreshingBookings = isFetching || isManuallyRefreshingBookings;

  const refreshBookingsOrResetFilters = async () => {
    if (isRefreshingBookings) return;
    setIsManuallyRefreshingBookings(true);
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => resolve());
    });
    if (hasActiveFilters) {
      setSearch("");
      setDateFrom("");
      setDateTo("");
      setStatusFilter("ALL");
      setPage(1);
    }
    try {
      await refetch().unwrap();
    } catch {
      toast({
        variant: "destructive",
        title: localizedText("Không thể tải lại danh sách booking", "Could not reload bookings"),
      });
    } finally {
      setIsManuallyRefreshingBookings(false);
    }
  };

  useEffect(() => {
    setPage(1);
  }, [search, dateFrom, dateTo, statusFilter, dateSort, pageSize]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  // Reset payment state when selectedBooking changes
  useEffect(() => {
    setPaymentMethod("bank");
    setCashAmountPaid("");
    setCashAmountTouched(false);
    setCheckoutUrl(null);
    setPaymentQrValue(null);
    setQrSecondsLeft(0);
    setQrExpiresAt(null);
    setPaymentError("");
    setPaymentSuccess("");
    setCashChangeAmount(null);
    setShowQrModal(false);
    if (selectedBooking && focusPaymentAfterRedirect.current) {
      window.requestAnimationFrame(() => paymentSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
      focusPaymentAfterRedirect.current = false;
    }
  }, [selectedBooking]);

  useEffect(() => {
    if (paymentMethod !== "cash" || !selectedBooking || cashAmountTouched) return;

    const paidAmount = roundVndAmount(Number(valueOf(selectedBooking, ["paidAmount", "amountPaid", "totalPaidAmount"]) ?? 0));
    const due = roundVndAmount(Math.max(0, bookingTotalIncludingSurcharges(selectedBooking) - paidAmount));
    setCashAmountPaid(String(due));
  }, [cashAmountTouched, paymentMethod, selectedBooking]);

  // Keep the displayed countdown aligned with the expiration time returned by PayOS.
  useEffect(() => {
    if (qrExpiresAt === null) return;
    const updateCountdown = () => {
      setQrSecondsLeft(Math.max(0, Math.ceil((qrExpiresAt - Date.now()) / 1000)));
    };
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [qrExpiresAt]);

  // Open Edit Modal & populate form
  const handleOpenEdit = (booking: BookingListItem) => {
    if (isCancelledBooking(booking)) {
      setEditError(localizedText("Booking đã bị hủy, không thể chỉnh sửa.", "Cancelled bookings cannot be edited."));
      return;
    }
    if (isCheckedOutBooking(booking)) {
      setEditError(localizedText("Booking đã checkout hoàn tất, không thể chỉnh sửa.", "Checked-out bookings cannot be edited."));
      return;
    }

    navigate("/bookings", { state: { editBooking: booking } });
  };

  // Save Booking Edits
  const handleSaveEdit = async () => {
    if (!editingBooking) return;

    if (isCancelledBooking(editingBooking)) {
      setEditError(localizedText("Booking đã bị hủy, không thể chỉnh sửa.", "Cancelled bookings cannot be edited."));
      return;
    }
    if (isCheckedOutBooking(editingBooking)) {
      setEditError(localizedText("Booking đã checkout hoàn tất, không thể chỉnh sửa.", "Checked-out bookings cannot be edited."));
      return;
    }

    const id = bookingId(editingBooking);
    const roomAmt = Number(editRoomTotal) || 0;
    const srvAmt = Number(editServiceTotal) || 0;
    const discAmt = Number(editDiscountTotal) || 0;
    const finalAmt = Math.max(0, roomAmt + srvAmt - discAmt);

    const updatePayload: BookingUpdateRequest = {
      bookingId: id,
      customerName: editCustomerName,
      bookingStatus: editBookingStatus,
      bookingChannel: editBookingChannel,
      roomTotal: roomAmt,
      serviceTotal: srvAmt,
      discountTotal: discAmt,
      finalAmount: finalAmt,
      notes: editNotes,
    };

    const changes: string[] = [];
    const englishChanges: string[] = [];
    const addFieldChange = (changed: boolean, vietnamese: string, english: string) => {
      if (!changed) return;
      changes.push(vietnamese);
      englishChanges.push(english);
    };
    addFieldChange(editCustomerName !== String(valueOf(editingBooking, ["customerName"]) ?? ""), "tên khách hàng", "customer name");
    addFieldChange(editBookingStatus !== String(valueOf(editingBooking, ["bookingStatus", "status"]) ?? ""), "trạng thái", "status");
    addFieldChange(editBookingChannel !== String(valueOf(editingBooking, ["bookingChannel", "channel"]) ?? ""), "kênh đặt phòng", "booking channel");
    addFieldChange(roomAmt !== bookingAmount(editingBooking, ["roomTotal"]), "tiền phòng", "room charge");
    addFieldChange(srvAmt !== bookingAmount(editingBooking, ["serviceTotal"]), "tiền dịch vụ", "service charge");
    addFieldChange(discAmt !== bookingAmount(editingBooking, ["discountTotal", "discountAmountTotal"]), "giảm giá", "discount");
    addFieldChange(editNotes !== String(valueOf(editingBooking, ["notes", "bookingNotes"]) ?? ""), "ghi chú", "notes");
    const updateDescription = changes.length > 0
      ? localizedText(
        `Booking #${id}: cập nhật ${changes.join(", ")}.`,
        `Booking #${id}: updated ${englishChanges.join(", ")}.`,
      )
      : localizedText(`Thông tin booking #${id} đã được lưu.`, `Booking #${id} information was saved.`);

    setEditError("");
    setEditSuccess("");
    if (bookingUpdateInFlight.current) return;
    bookingUpdateInFlight.current = true;
    try {
      await updateBookingApi({ id, request: updatePayload }).unwrap();
      setEditSuccess(localizedText("Cập nhật thông tin booking thành công!", "Booking information updated successfully!"));
    } catch (requestError) {
      console.error("Could not update booking", requestError);
      const responseError = requestError as { data?: { message?: string; error?: string }; error?: string };
      const errorMessage = responseError.data?.message
        ?? responseError.data?.error
        ?? responseError.error
        ?? localizedText("Không thể lưu thay đổi lên hệ thống. Vui lòng thử lại.", "Unable to save booking changes. Please try again.");
      setEditError(errorMessage);
      toast({
        variant: "destructive",
        title: localizedText("Cập nhật booking thất bại", "Booking update failed"),
        description: errorMessage,
      });
      return;
    } finally {
      bookingUpdateInFlight.current = false;
    }

    // Apply local update
    setLocalOverrides((prev) => ({
      ...prev,
      [id]: {
        customerName: editCustomerName,
        bookingStatus: editBookingStatus,
        bookingChannel: editBookingChannel,
        roomTotal: roomAmt,
        serviceTotal: srvAmt,
        discountTotal: discAmt,
        finalAmount: finalAmt,
        notes: editNotes,
      },
    }));

    setTimeout(() => {
      setEditingBooking(null);
    }, 1200);
  };

  // Handle Payment
  const handlePayBooking = async () => {
    if (!selectedBooking) return;
    if (isCancelledBooking(selectedBooking)) {
      setPaymentError(localizedText("Booking đã bị hủy, không thể tạo mã thanh toán.", "Cancelled bookings cannot generate payment codes."));
      setPaymentSuccess("");
      return;
    }
    setPaymentError("");
    setPaymentSuccess("");

    if (!paymentMethod) {
      setPaymentError(localizedText("Vui lòng chọn phương thức thanh toán.", "Select a payment method."));
      return;
    }

    if (paymentRequestInFlight.current) return;
    paymentRequestInFlight.current = true;
    try {
      if (paymentMethod === "cash") {
        const id = bookingId(selectedBooking);
        const amountPaid = roundVndAmount(Number(cashAmountPaid) || 0);
        const orderId = String(selectedBooking.orderId ?? selectedBooking.bookingId ?? id);
        if (!orderId || amountPaid <= 0) {
          setPaymentError(localizedText("Vui lòng nhập số tiền khách đưa hợp lệ.", "Enter a valid amount received from the guest."));
          return;
        }
        const totalDue = roundVndAmount(bookingTotalIncludingSurcharges(selectedBooking));
        const paidSoFar = roundVndAmount(Number(valueOf(selectedBooking, ["paidAmount", "amountPaid", "totalPaidAmount"]) ?? 0));
        const remainingDue = Math.max(0, totalDue - paidSoFar);
        const totalPaidAfterPayment = paidSoFar + amountPaid;
        const isFullyPaid = totalPaidAfterPayment >= totalDue;
        const fallbackChange = Math.max(0, amountPaid - remainingDue);
        try {
          const paymentResponse = await payWithCash({ orderId, amountPaid, note: localizedText("Thanh toán tiền mặt tại quầy", "Cash payment at front desk") }).unwrap();
          const responseChange = Number(
            paymentResponse?.changeAmount
            ?? paymentResponse?.refundAmount
            ?? paymentResponse?.cashChange
            ?? paymentResponse?.change
            ?? fallbackChange,
          );
          setCashChangeAmount(Number.isFinite(responseChange) ? roundVndAmount(responseChange) : fallbackChange);
          setLocalOverrides((prev) => ({
            ...prev,
            [id]: {
              ...prev[id],
              paidAmount: totalPaidAfterPayment,
              remainingAmount: Math.max(0, totalDue - totalPaidAfterPayment),
              ...(isFullyPaid ? { bookingStatus: "CONFIRMED", paymentStatus: "PAID", invoiceStatus: "PAID" } : {}),
            },
          }));
          dispatch(baseApi.util.invalidateTags(["Booking"]));
          setPaymentSuccess(localizedText(`Xác nhận đã thu ${money(amountPaid)} tiền mặt thành công!`, `Cash payment of ${money(amountPaid)} received successfully!`));
        } catch (error: any) {
          const data = error?.data;
          const message = typeof data === "string" ? data : data?.message ?? data?.result?.message ?? error?.message ?? "Không thể thanh toán tiền mặt.";
          setPaymentError(String(message));
        }
        return;
      }

      const orderId = selectedBooking.orderId ?? selectedBooking.bookingId ?? "";
      if (isCancelledBooking(selectedBooking)) {
        setPaymentError(localizedText(
          "Booking đã hết hạn hoặc bị hủy; không thể tạo link thanh toán mới.",
          "This booking has expired or been cancelled; a new payment link cannot be created.",
        ));
        return;
      }

      let qrUrl = "";
      let qrValue: string | null = null;
      let expirationTime: number | null = null;

      if (!orderId) {
        setPaymentError(localizedText("Không tìm thấy mã đơn để tạo thanh toán.", "Could not find an order ID to create a payment link."));
        return;
      }
      try {
        const response = await createPaymentQr({ orderId }).unwrap();
        if (response && response.checkoutUrl) {
          qrUrl = response.checkoutUrl;
          if (response.qrCode?.trim()) {
            qrValue = response.qrCode.trim();
          } else {
            setPaymentError(localizedText("PayOS không trả về mã QR. Bạn vẫn có thể mở trang thanh toán.", "PayOS did not return a QR code. You can still open the payment page."));
          }
          const expiresAtSeconds = Number(response.expiredAt);
          if (Number.isFinite(expiresAtSeconds) && expiresAtSeconds > 0) {
            expirationTime = expiresAtSeconds * 1000;
          }
        }
      } catch (error: any) {
        const data = error?.data;
        const message = typeof data === "string" ? data : data?.message ?? data?.result?.message ?? error?.message;
        if (qrUrl) {
          setPaymentError(localizedText("Không thể hiển thị mã QR. Bạn vẫn có thể mở trang thanh toán PayOS.", "Could not display the QR code. You can still open the PayOS payment page."));
        } else {
          setPaymentError(String(message ?? localizedText("Không thể tạo link thanh toán.", "Could not create a payment link.")));
          return;
        }
      }

      if (!qrUrl) {
        setPaymentError(localizedText("PayOS không trả về link thanh toán.", "PayOS did not return a payment link."));
        return;
      }

      setCheckoutUrl(qrUrl);
      setPaymentQrValue(qrValue);
      setQrExpiresAt(expirationTime);
      setQrSecondsLeft(expirationTime === null ? 0 : Math.max(0, Math.ceil((expirationTime - Date.now()) / 1000)));
      setShowQrModal(true);
    } finally {
      paymentRequestInFlight.current = false;
    }
  };

  const qrTimeLabel = `${String(Math.floor(qrSecondsLeft / 60)).padStart(2, "0")}:${String(qrSecondsLeft % 60).padStart(2, "0")}`;
  const isPendingPaymentBooking = String(selectedBooking?.bookingStatus ?? selectedBooking?.status ?? "").toUpperCase() === "PENDING";
  const isPaymentReceived = paymentStatus?.isPaid === true;
  const isCancelledAfterPayment = Boolean(paymentStatus?.bookingStatus?.startsWith("CANCELLED"));
  const selectedBookingTotal = selectedBooking ? bookingTotalIncludingSurcharges(selectedBooking) : 0;
  const cashBillTotal = selectedBookingTotal;
  const enteredCashAmount = roundVndAmount(Number(cashAmountPaid) || 0);
  const paidSoFar = roundVndAmount(Number(valueOf(selectedBooking, ["paidAmount", "amountPaid", "totalPaidAmount"]) ?? 0));
  const cashRemainingDue = Math.max(0, cashBillTotal - paidSoFar);
  const computedCashChange = roundVndAmount(Math.max(0, enteredCashAmount - cashRemainingDue));
  const displayCashChange = cashChangeAmount ?? computedCashChange;
  const paymentBlocked = !!selectedBooking && (() => {
    const finalAmount = selectedBookingTotal;
    const paidAmount = Number(valueOf(selectedBooking, ["paidAmount", "amountPaid", "totalPaidAmount"]) ?? 0);
    return roundVndAmount(paidAmount) >= finalAmount;
  })();
  const { earlyCheckinFeeTotal, lateCheckoutFeeTotal, otherSurchargesTotal } =
    getBookingSurchargeBreakdown(selectedBooking?.bookingDetails ?? []);

  const canCancelSelectedBooking = !!selectedBooking
    && ["PENDING", "CONFIRMED"].includes(
      String(selectedBooking.bookingStatus ?? "").trim().toUpperCase(),
    );

  const handleCancelSelectedBooking = async () => {
    if (!selectedBooking) return;
    const id = bookingId(selectedBooking);
    if (!id || id === "-") {
      setCancelError(localizedText("Không tìm thấy mã booking để hủy.", "Could not find the booking ID to cancel."));
      return;
    }
    if (!cancellationPreview || cancellationPreview.bookingId !== id) {
      setCancelError(localizedText("Chưa tải được số tiền hoàn chính xác. Vui lòng tải lại thông tin trước khi tiếp tục.", "The exact refund amount is not available. Reload the preview before continuing."));
      return;
    }
    if (cancelRefundEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cancelRefundEmail.trim())) {
      setCancelError(localizedText("Vui lòng nhập email khách hàng hợp lệ.", "Enter a valid guest email address."));
      return;
    }
    if (cancelRefundMethod === "CASH"
      && cancellationPreview.refundAmount > 0
      && !cashRefundConfirmed) {
      setCancelError(localizedText("Vui lòng xác nhận đã giao đúng số tiền hoàn hiển thị cho khách.", "Confirm that the exact displayed refund amount was handed to the guest."));
      return;
    }
    const hasAnyBankDetail = Object.values(cancelBankDetails).some((value) => value.trim());
    if (cancelRefundMethod === "BANK" && hasAnyBankDetail
      && (!cancelBankDetails.bankName.trim()
        || !cancelBankDetails.bankAccountName.trim()
        || !/^[0-9]{6,50}$/.test(cancelBankDetails.bankAccountNumber.trim()))) {
      setCancelError(localizedText(
        "Nếu nhập thông tin hoàn tiền, vui lòng nhập tên ngân hàng, tên chủ tài khoản và số tài khoản hợp lệ (6–50 chữ số).",
        "If providing refund details, enter a bank name, account holder name, and a valid account number (6–50 digits).",
      ));
      return;
    }
    setCancelError("");
    try {
      const response = await cancelBookingByStaff({
        bookingId: id,
        request: {
          ...(cancelReason.trim() ? { reason: cancelReason.trim() } : {}),
          refundMethod: cancelRefundMethod,
          ...(cancelRefundMethod === "CASH" ? { cashRefundConfirmed } : {}),
          confirmedRefundAmount: cancellationPreview.refundAmount,
          confirmedRoomRefundAmount: cancellationPreview.roomRefundAmount,
          confirmedServiceRefundAmount: cancellationPreview.serviceRefundAmount,
          confirmedRoomPenaltyAmount: cancellationPreview.roomPenaltyAmount,
          confirmedRefundPolicy: cancellationPreview.refundPolicy,
          ...(cancelRefundEmail.trim() ? { refundEmail: cancelRefundEmail.trim() } : {}),
          ...(cancelRefundMethod === "BANK" && hasAnyBankDetail ? {
            bankName: cancelBankDetails.bankName.trim(),
            bankCode: cancelBankDetails.bankCode.trim() || undefined,
            bankAccountName: cancelBankDetails.bankAccountName.trim(),
            bankAccountNumber: cancelBankDetails.bankAccountNumber.trim(),
          } : {}),
        },
      }).unwrap();
      const cancellationStatus = response?.result?.status;
      const actualRefundMethod = response?.result?.refundMethod ?? cancelRefundMethod;
      const refundAmount = Number(response?.result?.refundAmount ?? cancellationPreview.refundAmount);
      const priorRefundedAmount = Number(valueOf(selectedBooking, ["refundedAmount"]) ?? 0);
      const priorPaidAmount = Number(valueOf(selectedBooking, ["paidAmount", "amountPaid", "totalPaidAmount"]) ?? 0);
      const collectedAmount = Number(valueOf(selectedBooking, ["collectedAmount"]) ?? priorPaidAmount + priorRefundedAmount);
      const wasRefundedImmediately = cancellationStatus === "REFUNDED" && actualRefundMethod === "CASH";
      setLocalOverrides((current) => ({
        ...current,
        [id]: {
          ...current[id],
          bookingStatus: "CANCELLED_BY_STAFF",
          cancellationReason: response?.result?.reason ?? (cancelReason.trim() || null),
          cancelledAt: response?.result?.requestedAt ?? null,
          remainingAmount: 0,
          collectedAmount,
          refundedAmount: priorRefundedAmount + (wasRefundedImmediately ? refundAmount : 0),
        },
      }));
      void refetch();
      const refundMessage = cancellationStatus === "REFUND_BANK_DETAILS_REQUIRED"
        ? localizedText(
          `Booking đã hủy; cần bổ sung tài khoản ngân hàng trước khi duyệt hoàn ${refundMoney(refundAmount)}. Sau khi duyệt và chuyển khoản, tiền thường về trong 1–3 ngày làm việc.`,
          `Booking cancelled; add bank details before approving the ${refundMoney(refundAmount)} refund. After approval and transfer, funds usually arrive within 1–3 business days.`,
        )
        : cancellationStatus === "REFUND_REVIEW_PENDING"
        ? localizedText(
          `Booking đã hủy; khoản hoàn ${refundMoney(refundAmount)} đang chờ quản lý duyệt. Sau khi duyệt và chuyển khoản, tiền thường về trong 1–3 ngày làm việc.`,
          `Booking cancelled; the ${refundMoney(refundAmount)} refund is pending manager approval. After approval and transfer, funds usually arrive within 1–3 business days.`,
        )
        : cancellationStatus === "REFUNDED" && actualRefundMethod === "CASH"
        ? localizedText(
          `Booking đã hủy và đã ghi nhận hoàn tiền mặt ${refundMoney(refundAmount)} cho khách.`,
          `Booking cancelled and cash refund of ${refundMoney(refundAmount)} recorded.`,
        )
        : cancellationStatus === "NO_REFUND_REQUIRED"
        ? localizedText("Booking đã hủy; không phát sinh tiền hoàn.", "Booking cancelled; no refund is due.")
        : localizedText("Booking đã hủy thành công.", "Booking cancelled successfully.");
      setCancelFeedback(refundMessage);
      setSelectedBooking(null);
      setShowCancelConfirmation(false);
      setCancelReason("");
      setCancelRefundMethod("BANK");
      setCashRefundConfirmed(false);
      setCancelRefundEmail("");
      setCancelBankDetails({ bankName: "", bankCode: "", bankAccountName: "", bankAccountNumber: "" });
    } catch (error: unknown) {
      const apiError = error as { data?: unknown; message?: string };
      const errorData = apiError.data as { message?: string; result?: { message?: string } } | string | undefined;
      const message = typeof errorData === "string"
        ? errorData
        : errorData?.message ?? errorData?.result?.message ?? apiError.message ?? "Không thể hủy booking.";
      if (message.includes("đã thay đổi kể từ lúc xem trước")) {
        setCashRefundConfirmed(false);
        void refetchCancellationPreview();
        setCancelError(localizedText(
          "Số tiền hoàn đã thay đổi so với lúc xem trước. Booking chưa bị hủy; hãy kiểm tra lại số tiền mới.",
          "The refund amount changed since the preview. The booking was not cancelled; review the updated amount.",
        ));
      } else {
        setCancelError(localizeRefundErrorMessage(message));
      }
    }
  };

  return (
    <section className="booking-list-workspace mt-6 rounded-2xl border border-slate-200/80 bg-white shadow-sm">
      {/* Header */}
      <div className="flex flex-col gap-4 border-b border-slate-100 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2 text-blue-600">
            <CalendarDays size={18} />
            <span className="text-xs font-bold uppercase tracking-wider">{localizedText("Quản lý đặt phòng", "Booking management")}</span>
          </div>
          <h3 className="mt-2 text-lg font-bold text-slate-900">{localizedText("Danh sách booking", "Booking list")}</h3>
            <p className="mt-1 text-sm text-slate-500">{localizedText("Tra cứu, xem chi tiết, chỉnh sửa và thanh toán các đơn đặt phòng.", "Search, view, edit, and pay for bookings.")}</p>
        </div>
      </div>

      {cancelFeedback && (
        <div className="mx-5 mt-4 flex items-start justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          <span>{cancelFeedback}</span>
          <button
            type="button"
            onClick={() => setCancelFeedback("")}
            aria-label={localizedText("Đóng thông báo", "Dismiss notification")}
            className="shrink-0 rounded p-0.5 text-emerald-700 hover:bg-emerald-100"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Search Bar */}
      <div className="border-b border-slate-100 p-5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_150px_150px_180px_170px_auto] xl:items-end">
          <div className="relative min-w-0">
          <Search size={15} className="absolute left-3 top-3 text-slate-400" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={localizedText("Tìm mã booking, tên khách hàng...", "Search booking ID or guest name...")}
            aria-label={localizedText("Tìm booking", "Search bookings")}
            className="h-10 w-full min-w-0 rounded-lg border border-slate-200 pl-9 pr-10 text-sm outline-none focus:border-blue-400 transition-colors"
          />
          <ClearSearchButton value={search} onClear={() => setSearch("")} label={localizedText("Xóa tìm kiếm", "Clear search")} />
          </div>
          <div className="min-w-0">
            <DatePickerPopover
              value={parseDateFilterValue(dateFrom)}
              maxDate={parseDateFilterValue(dateTo)}
              onChange={(date) => setDateFrom(formatDateFilterValue(date))}
              placeholder={localizedText("Chọn ngày", "Select date")}
              buttonClassName="flex h-10 w-full min-w-0 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 transition hover:border-blue-300 hover:text-blue-600"
              align="start"
            />
          </div>
          <div className="min-w-0">
            <DatePickerPopover
              value={parseDateFilterValue(dateTo)}
              minDate={parseDateFilterValue(dateFrom)}
              onChange={(date) => setDateTo(formatDateFilterValue(date))}
              placeholder={localizedText("Chọn ngày", "Select date")}
              buttonClassName="flex h-10 w-full min-w-0 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 transition hover:border-blue-300 hover:text-blue-600"
              align="start"
            />
          </div>
          <div className="min-w-0">
            <SearchableFilter
              value={statusFilter}
              options={statusFilterOptions}
              onChange={setStatusFilter}
              searchPlaceholder={localizedText("Tìm trạng thái...", "Search statuses...")}
              emptyMessage={localizedText("Không tìm thấy trạng thái.", "No statuses found.")}
              ariaLabel={localizedText("Tìm và chọn trạng thái booking", "Search and select a booking status")}
              className="w-full"
            />
          </div>
          <div className="min-w-0">
            <FilterSelect aria-label={localizedText("Sắp xếp", "Sort")} value={dateSort} onChange={(event) => setDateSort(event.target.value as "asc" | "desc")} className="h-10 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-3 text-sm font-normal text-slate-700 outline-none focus:border-blue-400"><option value="desc">{localizedText("Mới nhất trước", "Newest first")}</option><option value="asc">{localizedText("Cũ nhất trước", "Oldest first")}</option></FilterSelect>
          </div>
          <div className="flex items-end gap-2">
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label={localizedText("Tùy chỉnh cột", "Customize columns")}
                  className="flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-50"
                >
                  <Columns3 size={16} />
                  {localizedText("Cột", "Columns")}
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-60 p-2">
                <p className="px-2 py-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {localizedText("Hiển thị cột", "Show columns")}
                </p>
                {BOOKING_TABLE_COLUMNS.map((column) => {
                  const isLastVisibleColumn = shownBookingColumns.length === 1 && visibleColumns[column.id];
                  return (
                    <label key={column.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm text-slate-700 hover:bg-slate-50">
                      <input
                        type="checkbox"
                        checked={visibleColumns[column.id]}
                        disabled={isLastVisibleColumn}
                        onChange={(event) => {
                          setVisibleColumns((current) => ({ ...current, [column.id]: event.target.checked }));
                        }}
                        className="h-4 w-4 rounded border-slate-300 accent-blue-600"
                      />
                      {localizedText(column.label[0], column.label[1])}
                    </label>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setVisibleColumns({
                    booking: true,
                    date: true,
                    customer: true,
                    room: true,
                    services: true,
                    discount: true,
                    collected: true,
                    refunded: true,
                    balance: true,
                    total: true,
                    status: true,
                    actions: true,
                  })}
                  className="mt-1 w-full rounded-md border-t border-slate-100 px-2 pt-2 text-left text-xs font-semibold text-blue-700 hover:text-blue-800"
                >
                  {localizedText("Hiện tất cả cột", "Show all columns")}
                </button>
              </PopoverContent>
            </Popover>
            <button
              type="button"
              onClick={() => void refreshBookingsOrResetFilters()}
              disabled={isRefreshingBookings}
              aria-label={hasActiveFilters
                ? localizedText("Xóa bộ lọc", "Reset filters")
                : localizedText("Tải lại danh sách booking", "Reload bookings")}
              title={hasActiveFilters
                ? localizedText("Xóa bộ lọc", "Reset filters")
                : localizedText("Tải lại danh sách booking", "Reload bookings")}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60"
              aria-busy={isRefreshingBookings}
            >
              {isRefreshingBookings
                ? <RefreshCw size={16} className="animate-spin" />
                : hasActiveFilters
                ? <RotateCcw size={15} />
                : <RefreshCw size={16} />}
            </button>
          </div>
        </div>
      </div>

      {/* Booking Table */}
      {isBookingListLoading ? (
        <div role="status" aria-live="polite" className="mx-5 my-4 flex min-h-48 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-8 text-sm text-blue-700">
          <RefreshCw size={17} className="animate-spin" />
          <span>{localizedText("Đang tải danh sách booking...", "Loading bookings...")}</span>
        </div>
      ) : isError && fetchedBookings.length === 0 ? (
        <div role="alert" className="mx-5 my-4 rounded-xl border border-rose-200 bg-rose-50 p-6 text-center">
          <p className="text-sm text-rose-700">{localizedText("Không thể tải danh sách booking của chi nhánh.", "Could not load this branch's bookings.")}</p>
          <button type="button" onClick={() => void refetch()} className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">
            {localizedText("Thử lại", "Try again")}
          </button>
        </div>
      ) : (
        <FilterResultStatus filterKey={JSON.stringify([search, dateFrom, dateTo, statusFilter, dateSort])}>
        {filteredBookings.length === 0 ? <p className="p-8 text-center text-sm text-slate-500">{localizedText("Chưa có booking phù hợp.", "No matching bookings found.")}</p> : <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-500">
                <tr>
                  <th scope="col" className="whitespace-nowrap px-3 py-3">{localizedText("STT", "No.")}</th>
                  {shownBookingColumns.map((column) => (
                    <th key={column.id} className={`whitespace-nowrap px-3 py-3 ${["room", "services", "discount", "collected", "refunded", "balance", "total"].includes(column.id) ? "text-right" : ""}`}>
                      {localizedText(column.label[0], column.label[1])}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedBookings.map((booking, index) => {
                  const status = textOf(booking, ["bookingStatus"], "PENDING");
                  const isPaid = status === "PAID" || status === "Đã thanh toán";
                  const isCancelled = isCancelledBooking(booking);
                  const isCheckedOut = isCheckedOutBooking(booking);
                  const bookingDiscount = valueOf(booking, ["discountAmountTotal", "discountTotal", "totalDiscountAmount"]) ?? valueOf(booking, ["discountRoomAmount", "discountServiceAmount"]);
                  const bookingPaid = valueOf(booking, ["paidAmount", "amountPaid", "totalPaidAmount"]);
                  const finalAmountNumber = bookingTotalIncludingSurcharges(booking);
                  const paidAmountNumber = Number(bookingPaid ?? 0);
                  const refundedAmount = Number(valueOf(booking, ["refundedAmount"]) ?? 0);
                  const collectedAmount = Number(valueOf(booking, ["collectedAmount"]) ?? (paidAmountNumber + refundedAmount));
                  const guestDue = isCancelled ? 0 : finalAmountNumber - paidAmountNumber;
                  const isFullyPaid = guestDue === 0;
                  const isHotelOwesCustomer = guestDue < 0;
                  const displayRemaining = Math.abs(guestDue);
                  return (
                    <tr key={`${bookingId(booking)}-${index}`} className="hover:bg-slate-50/80 transition-colors">
                    <td className="whitespace-nowrap px-3 py-4 tabular-nums text-slate-500">{(safePage - 1) * pageSize + index + 1}</td>
                    {visibleColumns.booking && <td className="whitespace-nowrap px-3 py-4 font-semibold text-blue-700">{bookingId(booking)}</td>}
                    {visibleColumns.date && <td className="whitespace-nowrap px-3 py-4 text-slate-600">{formatServerTimestamp(booking.createdAt)}</td>}
                    {visibleColumns.customer && <td className="max-w-40 truncate px-3 py-4 font-medium text-slate-800">{textOf(booking, ["customerName"])}</td>}
                    {visibleColumns.room && <td className="whitespace-nowrap px-3 py-4 text-right text-slate-700">{money(booking.roomTotal)}</td>}
                    {visibleColumns.services && <td className="whitespace-nowrap px-3 py-4 text-right text-slate-700">{money(booking.serviceTotal)}</td>}
                    {visibleColumns.discount && <td className="whitespace-nowrap px-3 py-4 text-right text-rose-600">{money(bookingDiscount)}</td>}
                    {visibleColumns.collected && <td className="whitespace-nowrap px-3 py-4 text-right text-emerald-700">{money(collectedAmount)}</td>}
                    {visibleColumns.refunded && <td className="whitespace-nowrap px-3 py-4 text-right text-purple-700">{money(refundedAmount)}</td>}
                    {visibleColumns.balance && <td className={`whitespace-nowrap px-3 py-4 text-right font-medium ${isFullyPaid ? "text-emerald-700 font-semibold" : isHotelOwesCustomer ? "text-purple-700" : "text-amber-700"}`}>
                        {isFullyPaid ? money(0) : isHotelOwesCustomer ? `(-${money(displayRemaining)})` : money(displayRemaining)}
                      </td>}
                    {visibleColumns.total && <td className="whitespace-nowrap px-3 py-4 text-right font-bold text-blue-700">{money(finalAmountNumber)}</td>}
                    {visibleColumns.status && <td className="whitespace-nowrap px-3 py-4">
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ${
                            isPaid
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : status.includes("CONFIRMED")
                              ? "bg-blue-50 text-blue-700 border border-blue-200"
                              : "bg-amber-50 text-amber-700 border border-amber-200"
                          }`}
                        >
                          {bookingStatusLabel(booking)}
                        </span>
                      </td>}
                      {visibleColumns.actions && <td className="px-3 py-4">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedBooking(booking);
                              setPaymentError("");
                            }}
                            className="flex items-center gap-1 whitespace-nowrap rounded-lg border border-blue-200 px-2 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 transition-colors"
                          >
                            <Eye size={14} />
                            {localizedText("Chi tiết", "Details")}
                          </button>
                          <button
                            type="button"
                            disabled={isCancelled || isCheckedOut}
                            title={isCancelled
                              ? localizedText("Booking đã hủy nên không thể chỉnh sửa", "Cancelled bookings cannot be edited")
                              : isCheckedOut
                              ? localizedText("Booking đã checkout hoàn tất nên không thể chỉnh sửa", "Checked-out bookings cannot be edited")
                              : localizedText("Chỉnh sửa booking", "Edit booking")}
                            onClick={() => handleOpenEdit(booking)}
                            className={editActionButtonClassName}
                          >
                            <Pencil size={14} />
                            {localizedText("Chỉnh sửa", "Edit")}
                          </button>
                        </div>
                      </td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ListPagination totalItems={filteredBookings.length} page={safePage} pageSize={pageSize} mode="table" onPageChange={setPage} onPageSizeChange={setPageSize} />
        </>}
        </FilterResultStatus>
      )}

      {/* ========================================== */}
      {/* MODAL 1: CHI TIẾT & THANH TOÁN BOOKING     */}
      {/* ========================================== */}
      {selectedBooking && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 p-4 backdrop-blur-sm overflow-y-auto">
          <div className="my-8 max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
            {/* Modal Header */}
            <div className="flex items-start justify-between border-b border-slate-100 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-blue-600">{localizedText("Chi tiết booking", "Booking details")}</span>
                  <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                    {bookingStatusLabel(selectedBooking)}
                  </span>
                </div>
                <h3 className="mt-1 text-2xl font-bold text-slate-900">{bookingId(selectedBooking)}</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBooking(null)}
                aria-label={localizedText("Đóng", "Close")}
                className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            {/* Cancelled Booking Warning Banner */}
            {isCancelledBooking(selectedBooking) && (
              <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 flex items-center gap-3">
                <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
                <div>
                  <p className="font-bold">
                    {cancellationStatusLabel(selectedBooking) || localizedText("Đơn đặt phòng này đã bị hủy", "This booking has been cancelled")}
                  </p>
                  {selectedBooking.cancellationReason && (
                    <p className="mt-1 text-xs text-rose-700">
                      {localizedText("Lý do:", "Reason:")} {selectedBooking.cancellationReason}
                    </p>
                  )}
                  {selectedBooking.cancelledAt && (
                    <p className="mt-1 text-xs text-rose-700">
                      {localizedText("Thời điểm:", "Cancelled at:")} {formatServerTimestamp(selectedBooking.cancelledAt)}
                    </p>
                  )}
                  <p className="text-xs text-rose-600 mt-1">{localizedText("Không thể tạo mã thanh toán QR hoặc thu tiền cho đơn phòng đã bị hủy.", "QR payment or collection is unavailable for a cancelled booking.")}</p>
                </div>
              </div>
            )}

            {/* Modal Body: Single Column */}
            <div className="mt-6 grid gap-6 grid-cols-1">
              {/* Booking Details */}
              <div className="flex flex-col gap-4">
                <div className="booking-general-info rounded-xl border border-slate-100 bg-slate-50/70 p-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">{localizedText("Thông tin chung", "General information")}</h4>
                  <div className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <p className="text-xs text-slate-500">{localizedText("Khách hàng", "Guest")}</p>
                      <p className="font-semibold text-slate-900">{textOf(selectedBooking, ["customerName"])}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">{localizedText("Ngày đặt phòng", "Booking date")}</p>
                      <p className="font-semibold text-slate-900">{formatServerTimestamp(selectedBooking.createdAt)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">{localizedText("Kênh đặt phòng", "Booking channel")}</p>
                      <p className="font-semibold text-slate-900">{textOf(selectedBooking, ["bookingChannel"])}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">{localizedText("Mã đơn hàng", "Order ID")}</p>
                      <p className="font-semibold text-slate-900">{textOf(selectedBooking, ["orderId", "bookingId"])}</p>
                    </div>
                  </div>
                </div>

                {/* Pricing Summary */}
                <div className="booking-pricing-summary rounded-xl border border-blue-100 bg-blue-50/40 p-4 order-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-blue-700 mb-3">{localizedText("Chi tiết thanh toán", "Payment details")}</h4>
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between text-slate-600">
                      <span>{localizedText("Tổng tiền phòng:", "Room total:")}</span>
                      <span className="font-semibold text-slate-900">{money(selectedBooking.roomTotal)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>{localizedText("Tổng tiền dịch vụ:", "Service total:")}</span>
                      <span className="font-semibold text-slate-900">{money(selectedBooking.serviceTotal)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>{localizedText("Tổng phụ thu check-in sớm:", "Early check-in surcharge:")}</span>
                      <span className="font-semibold text-amber-700">{money(earlyCheckinFeeTotal)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>{localizedText("Tổng phụ thu check-out trễ:", "Late check-out surcharge:")}</span>
                      <span className="font-semibold text-amber-700">{money(lateCheckoutFeeTotal)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>{localizedText("Tổng phụ thu khác:", "Other surcharges:")}</span>
                      <span className="font-semibold text-amber-700">{money(otherSurchargesTotal)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>{localizedText("Tổng giảm giá phòng:", "Room discount:")}</span>
                      <span className="font-semibold text-rose-600">{money(valueOf(selectedBooking, ["discountRoomAmount", "roomDiscountAmount"]))}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>{localizedText("Tổng giảm giá dịch vụ:", "Service discount:")}</span>
                      <span className="font-semibold text-rose-600">{money(valueOf(selectedBooking, ["discountServiceAmount", "serviceDiscountAmount"]))}</span>
                    </div>
                    <div className="flex justify-between text-rose-600">
                      <span>{localizedText("Tổng tiền giảm giá:", "Total discount:")}</span>
                      <span className="font-semibold">{money(valueOf(selectedBooking, ["discountAmountTotal", "discountTotal", "totalDiscountAmount"]))}</span>
                    </div>
                    <div className="flex justify-between text-emerald-700">
                      <span>{localizedText("Tổng đã thanh toán:", "Total paid:")}</span>
                      <span className="font-semibold">{money(valueOf(selectedBooking, ["collectedAmount", "paidAmount", "amountPaid", "totalPaidAmount"]))}</span>
                    </div>
                    {Number(valueOf(selectedBooking, ["refundedAmount"]) ?? 0) > 0 && (
                      <div className="flex justify-between text-purple-700">
                        <span>{localizedText("Đã hoàn cho khách:", "Refunded to guest:")}</span>
                        <span className="font-semibold">{money(valueOf(selectedBooking, ["refundedAmount"]))}</span>
                      </div>
                    )}
                    {(() => {
                      if (isCancelledBooking(selectedBooking)) {
                        return (
                          <div className="flex justify-between rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-slate-700">
                            <span className="font-semibold">{localizedText("Trạng thái thanh toán:", "Payment status:")}</span>
                            <span className="text-right font-bold">
                              {localizedText(
                                "Booking đã hủy — không còn khoản phải thu từ khách.",
                                "Booking cancelled — no further payment is due from the guest.",
                              )}
                            </span>
                          </div>
                        );
                      }

                      const finalAmount = selectedBookingTotal;
                      const paidAmount = roundVndAmount(Number(valueOf(selectedBooking, ["paidAmount", "amountPaid", "totalPaidAmount"]) ?? 0));
                      const diff = finalAmount - paidAmount;

                      if (diff === 0) {
                        return (
                          <div className="flex justify-between rounded-lg bg-emerald-50/80 p-2.5 text-emerald-800 border border-emerald-200">
                            <span className="font-semibold">{localizedText("Trạng thái thanh toán:", "Payment status:")}</span>
                            <span className="font-bold text-emerald-700">{localizedText("Đã thanh toán đủ số tiền", "Paid in full")}</span>
                          </div>
                        );
                      }

                      if (diff > 0) {
                        return (
                          <div className="flex justify-between rounded-lg bg-amber-50/80 p-2.5 text-amber-900 border border-amber-200">
                            <span className="font-semibold">{localizedText("Số tiền khách cần thanh toán thêm:", "Additional amount due:")}</span>
                            <span className="font-bold text-amber-700">{money(diff)}</span>
                          </div>
                        );
                      }

                      return (
                        <div className="flex justify-between rounded-lg bg-purple-50/80 p-2.5 text-purple-900 border border-purple-200">
                          <span className="font-semibold">{localizedText("Số tiền cần hoàn lại cho khách:", "Refund due to guest:")}</span>
                          <span className="font-bold text-purple-700">{money(Math.abs(diff))}</span>
                        </div>
                      );
                    })()}
                    <div className="flex justify-between border-t border-blue-200/60 pt-2.5 text-base font-bold text-blue-900">
                      <span>{localizedText("Tổng tiền booking:", "Booking total:")}</span>
                      <span>{money(selectedBookingTotal)}</span>
                    </div>
                  </div>
                </div>

                {/* Booking Room Details */}
                {selectedBooking.bookingDetails && selectedBooking.bookingDetails.length > 0 && (
                  <div className="booking-room-details order-2">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">{localizedText("Chi tiết phòng lưu trú", "Stay room details")}</h4>
                    <div className="space-y-2">
                      {selectedBooking.bookingDetails.map((detail, idx) => {
                        const serviceRequests = bookingServices(detail);
                        const roomName = String(detail.roomName ?? detail.roomTypeName ?? detail.roomType ?? "");
                        const numAdults = Number(detail.numAdults ?? 0);
                        const numChildren = Number(detail.numChildren ?? 0);
                        const numInfants = Number(detail.numInfants ?? 0);
                        const roomSubtotal = Number(detail.roomSubTotal ?? detail.roomSubtotal ?? 0);
                        const roomPricePerNight = detail.baseRoomPricePerNight ?? detail.roomPrice;
                        const actualCheckInTime = detail.actualCheckInTime ?? detail.actualCheckIn ?? detail.realCheckInTime ?? detail.checkInActualTime ?? null;
                        const actualCheckOutTime = detail.actualCheckOutTime ?? detail.actualCheckOut ?? detail.realCheckOutTime ?? detail.checkOutActualTime ?? null;
                        const bookingCheckInTime = detail.checkInTime ?? null;
                        const bookingCheckOutTime = detail.checkOutTime ?? null;
                        const extraFeeValue = detail.extraAdultFeePerNight ?? detail.extraAdultFee ?? detail.extraCharge ?? detail.surcharge ?? detail.additionalFee ?? 0;
                        const earlyCheckinFee = Number(detail.earlyCheckInFee ?? detail.earlyCheckinFee ?? 0);
                        const lateCheckoutFee = Number(detail.lateCheckOutFee ?? detail.lateCheckoutFee ?? detail.lateFee ?? 0);
                        const otherSurcharges = Number(detail.otherSurcharges ?? 0);
                        const roomSubtotalWithSurcharges = roomSubtotal
                          + (Number.isFinite(earlyCheckinFee) ? earlyCheckinFee : 0)
                          + (Number.isFinite(lateCheckoutFee) ? lateCheckoutFee : 0)
                          + (Number.isFinite(otherSurcharges) ? otherSurcharges : 0);
                        const serviceSubtotal = serviceRequests.reduce((total, serviceRequest) => {
                          const serviceId = String(serviceRequest.serviceId ?? serviceRequest.id ?? "");
                          const service = hotelServices.find((item) => String(item.id) === serviceId);
                          const quantity = Number(serviceRequest.quantity ?? 1);
                          const price = Number(serviceRequest.price ?? service?.price ?? 0);
                          const subTotal = serviceRequest.subTotal == null
                            ? Number.NaN
                            : Number(serviceRequest.subTotal);
                          return total + (Number.isFinite(subTotal) ? subTotal : price * quantity);
                        }, 0);
                        const detailSubtotal = roomSubtotalWithSurcharges + serviceSubtotal;
                        const hasValue = (value: unknown) => Boolean(value !== null && value !== undefined && String(value).trim() && String(value).toUpperCase() !== "NULL");
                        const hasActualCheckInValue = hasValue(actualCheckInTime);
                        const hasActualCheckOutValue = hasValue(actualCheckOutTime);
                        const hasBookingCheckInValue = hasValue(bookingCheckInTime);
                        const hasBookingCheckOutValue = hasValue(bookingCheckOutTime);
                        const hasEarlyCheckinFeeValue = Number.isFinite(earlyCheckinFee) && earlyCheckinFee > 0;
                        const hasLateCheckoutFeeValue = Number.isFinite(lateCheckoutFee) && lateCheckoutFee > 0;
                        const hasOtherSurchargesValue = Number.isFinite(otherSurcharges) && otherSurcharges > 0;
                        const roomStatus = String(detail.bookingStatusType ?? detail.bookingDetailStatus ?? detail.status ?? "").trim().toUpperCase();
                        const isRoomStayCompleted = roomStatus === "CHECKED_OUT";
                        const isRoomCancelled = roomStatus === "CANCELLED";
                        const cancelledAt = detail.cancelledAt ?? detail.canceledAt ?? null;
                        const cancelledBy = detail.cancelledBy ?? detail.canceledBy ?? null;
                        return <div key={idx} className="rounded-lg border border-slate-200 p-3 text-xs text-slate-700 bg-white">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="font-bold text-slate-800">{localizedText("Phòng", "Room")}: {String(detail.roomNumber ?? detail.roomId ?? "-")}</p>
                                {isRoomStayCompleted && (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-700">
                                    <Check size={12} aria-hidden="true" />
                                    {localizedText("Đã hoàn thành", "Completed")}
                                  </span>
                                )}
                                {isRoomCancelled && (
                                  <span className="inline-flex items-center rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-700">
                                    {localizedText("Đã hủy", "Cancelled")}
                                  </span>
                                )}
                              </div>
                              {roomName && <p className="mt-0.5 text-slate-500">{localizedText("Loại phòng", "Room type")}: {roomName}</p>}
                              <div className="mt-1 flex flex-wrap gap-1.5">
                                <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-700">
                                  {localizedText("Người lớn", "Adults")}: {numAdults}
                                </span>
                                <span className="rounded-full bg-violet-50 px-2 py-0.5 text-xs font-semibold text-violet-700">
                                  {localizedText("Trẻ em", "Children")}: {numChildren}
                                </span>
                                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700">
                                  {localizedText("Trẻ sơ sinh", "Infants")}: {numInfants}
                                </span>
                              </div>
                            </div>
                            {(detail.roomSubTotal !== undefined || detail.roomSubtotal !== undefined || hasEarlyCheckinFeeValue || hasLateCheckoutFeeValue || hasOtherSurchargesValue || serviceRequests.length > 0) && (
                              <div className="shrink-0 text-right">
                                <strong className="text-blue-700">{localizedText("Tạm tính", "Subtotal")}: {money(detailSubtotal)}</strong>
                                <p className="mt-0.5 text-xs text-slate-500">
                                  {localizedText("Phòng + phụ thu", "Room + surcharges")} {money(roomSubtotalWithSurcharges)} + {localizedText("dịch vụ", "services")} {money(serviceSubtotal)}
                                </p>
                              </div>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap justify-between gap-2 text-slate-500">
                            {hasBookingCheckInValue && <span>{localizedText("Nhận", "Check-in")}: {formatDate(bookingCheckInTime)}</span>}
                            {hasBookingCheckOutValue && <span>{localizedText("Trả", "Check-out")}: {formatDate(bookingCheckOutTime)}</span>}
                          </div>
                          {isRoomCancelled && (
                            <div className="mt-1 grid gap-1 text-rose-700">
                              {cancelledAt && (
                                <p>{localizedText("Thời gian hủy", "Cancelled at")}: {formatServerTimestamp(cancelledAt)}</p>
                              )}
                              {cancelledBy && (
                                <p>{localizedText("Người hủy", "Cancelled by")}: {String(cancelledBy)}</p>
                              )}
                            </div>
                          )}
                          {(hasActualCheckInValue || hasActualCheckOutValue || Number(extraFeeValue) > 0 || hasEarlyCheckinFeeValue || hasLateCheckoutFeeValue || hasOtherSurchargesValue) && (
                            <div className="mt-1 grid gap-1 text-slate-500">
                              {hasActualCheckInValue && <div className="flex justify-between gap-3"><span>{localizedText("Check-in thực tế", "Actual check-in")}: {formatDate(actualCheckInTime)}</span></div>}
                              {hasActualCheckOutValue && <div className="flex justify-between gap-3"><span>{localizedText("Check-out thực tế", "Actual check-out")}: {formatDate(actualCheckOutTime)}</span></div>}
                              {Number(extraFeeValue) > 0 && <div className="flex justify-between gap-3"><span>{localizedText("Phụ thu", "Surcharge")}: {money(extraFeeValue)}</span></div>}
                              {hasEarlyCheckinFeeValue && <div className="flex justify-between gap-3"><span>{localizedText("Phí check-in sớm", "Early check-in fee")}: {money(earlyCheckinFee)}</span></div>}
                              {hasLateCheckoutFeeValue && <div className="flex justify-between gap-3 text-amber-700"><span>{localizedText("Phí check-out trễ", "Late check-out fee")}: {money(lateCheckoutFee)}</span></div>}
                              {hasOtherSurchargesValue && <div className="flex justify-between gap-3 text-amber-700"><span>{localizedText("Phụ thu khác", "Other surcharges")}: {money(otherSurcharges)}</span></div>}
                            </div>
                          )}
                          {roomPricePerNight !== undefined && <p className="mt-1 text-slate-500">{localizedText("Giá phòng/đêm", "Room rate/night")}: {money(roomPricePerNight)}</p>}
                          <div className="mt-3 border-t border-slate-100 pt-2">
                            <p className="font-semibold text-slate-600">{localizedText("Dịch vụ", "Services")} ({serviceRequests.length})</p>
                            {serviceRequests.length > 0 ? (
                              <div className="mt-1">
                                <div className="grid grid-cols-[minmax(0,1fr)_4.5rem_5rem_6rem] gap-3 border-b border-slate-100 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">
                                  <span>{localizedText("Tên dịch vụ", "Service")}</span>
                                  <span className="whitespace-nowrap text-right">{localizedText("Số lượng", "Quantity")}</span>
                                  <span className="text-right">{localizedText("Đơn giá", "Unit price")}</span>
                                  <span className="text-right">{localizedText("Thành tiền", "Amount")}</span>
                                </div>
                                <div className="space-y-1">
                                {serviceRequests.map((serviceRequest, serviceIndex) => {
                                  const serviceId = String(serviceRequest.serviceId ?? serviceRequest.id ?? "");
                                  const service = hotelServices.find((item) => String(item.id) === serviceId);
                                  const serviceName = String(serviceRequest.serviceName ?? serviceRequest.name ?? service?.name ?? `Dịch vụ #${serviceId || serviceIndex + 1}`);
                                  const quantity = Number(serviceRequest.quantity ?? 1);
                                  const price = serviceRequest.price ?? service?.price;
                                  const subTotal = Number(serviceRequest.subTotal ?? Number(price ?? 0) * quantity);
                                  const usedAt = serviceRequest.used === true ? serviceRequest.usedAt : null;
                                  return <div key={`${serviceId}-${serviceIndex}`} className="grid grid-cols-[minmax(0,1fr)_3rem_5rem_6rem] items-center gap-3 border-b border-slate-50 py-1 last:border-0 text-slate-500">
                                    <span className="min-w-0 truncate" title={usedAt ? `${localizedText("Dùng", "Used")}: ${formatServerTimestamp(usedAt)}` : undefined}>{serviceName}</span>
                                    <span className="whitespace-nowrap text-right tabular-nums">{quantity}</span>
                                    <strong className="whitespace-nowrap text-right tabular-nums text-blue-700">{price !== undefined ? money(Number(price)) : "-"}</strong>
                                    <strong className="whitespace-nowrap text-right tabular-nums text-slate-700">{Number.isFinite(subTotal) ? money(subTotal) : "-"}</strong>
                                  </div>;
                                })}
                                </div>
                              </div>
                            ) : <p className="mt-1 text-slate-400">{localizedText("Không sử dụng dịch vụ", "No services used")}</p>}
                          </div>
                        </div>;
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Payment Section */}
              <div ref={paymentSectionRef} className="booking-payment-section flex flex-col justify-between rounded-xl border border-slate-200 p-5 bg-white">
                <div>
                  <div className="flex items-center gap-2 mb-3">
                    <CreditCard size={18} className="text-blue-600" />
                    <h4 className="text-base font-bold text-slate-900">{localizedText("Thanh toán Booking", "Booking payment")}</h4>
                  </div>
                  <p className="text-xs text-slate-500 mb-4">
                    {localizedText("Chọn phương thức thanh toán để quét mã QR ngân hàng hoặc thu tiền mặt trực tiếp.", "Choose a payment method to scan a bank QR code or collect cash directly.")}
                  </p>

                  {/* Payment Method Selector */}
                  <div className="space-y-3">
                    <button
                      type="button"
                      onClick={() => {
                        setPaymentMethod("bank");
                        setPaymentError("");
                        setPaymentSuccess("");
                      }}
                      className={`flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition-all ${
                        paymentMethod === "bank"
                          ? "border-blue-500 bg-blue-50/60 ring-2 ring-blue-500/20"
                          : "border-slate-200 hover:border-slate-300 hover:bg-slate-50"
                      }`}
                    >
                      <div className={`mt-0.5 grid h-9 w-9 place-items-center rounded-lg ${paymentMethod === "bank" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600"}`}>
                        <QrCode size={20} />
                      </div>
                      <div className="flex-1">
                        <div className="flex items-center justify-between">
                          <strong className="text-sm text-slate-800">{localizedText("QR Ngân hàng", "Bank QR")} (VietQR / PayOS)</strong>
                          {paymentMethod === "bank" && <Check size={16} className="text-blue-600 font-bold" />}
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">{localizedText("Tạo mã QR chuyển khoản tự động qua hệ thống ngân hàng.", "Generate a bank transfer QR code automatically.")}</p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setPaymentMethod("cash");
                        if (!cashAmountTouched && selectedBooking) {
                          const finalAmount = selectedBookingTotal;
                          const paidAmount = roundVndAmount(Number(valueOf(selectedBooking, ["paidAmount", "amountPaid", "totalPaidAmount"]) ?? 0));
                          const due = roundVndAmount(Math.max(0, finalAmount - paidAmount));
                          setCashAmountPaid(String(due));
                        }
                        setPaymentError("");
                        setPaymentSuccess("");
                      }}
                      className={`flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition-all ${
                        paymentMethod === "cash"
                          ? "border-emerald-500 bg-emerald-50/60 ring-2 ring-emerald-500/20"
                          : "border-slate-200 hover:border-slate-300 hover:bg-slate-50"
                      }`}
                    >
                      <div className={`mt-0.5 grid h-9 w-9 place-items-center rounded-lg ${paymentMethod === "cash" ? "bg-emerald-600 text-white" : "bg-slate-100 text-slate-600"}`}>
                        <Banknote size={20} />
                      </div>
                      <div className="flex-1">
                        <div className="flex items-center justify-between">
                          <strong className="text-sm text-slate-800">{localizedText("Tiền mặt tại quầy", "Cash at front desk")}</strong>
                          {paymentMethod === "cash" && <Check size={16} className="text-emerald-600 font-bold" />}
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">{localizedText("Xác nhận đã thu tiền mặt trực tiếp từ khách hàng.", "Confirm that cash was collected directly from the guest.")}</p>
                      </div>
                    </button>
                    {paymentMethod === "cash" && (
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3">
                        <label className="block text-sm font-semibold text-slate-700">
                          {localizedText("Tiền khách đưa", "Cash received")}
                          <div className="relative mt-1.5">
                            <input type="number" min="1" step="1" value={cashAmountPaid} onChange={(event) => {
                              setCashAmountPaid(event.target.value);
                              setCashAmountTouched(true);
                            }} placeholder={localizedText("Nhập số tiền khách đưa", "Enter the amount received")} className="h-10 w-full rounded-lg border border-emerald-200 bg-white px-3 pr-10 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100" />
                            <span className="pointer-events-none absolute right-3 top-2.5 text-sm text-slate-400">{i18n.language.startsWith("en") ? "VND" : "VNĐ"}</span>
                          </div>
                          <span className="mt-1 block text-xs font-normal text-slate-500">
                            {(() => {
                              const finalAmount = selectedBookingTotal;
                              const paidAmount = roundVndAmount(Number(valueOf(selectedBooking, ["paidAmount", "amountPaid", "totalPaidAmount"]) ?? 0));
                              const remainingToCollect = roundVndAmount(Math.max(0, finalAmount - paidAmount));
                              return `${localizedText("Tổng cần thu", "Total to collect")}: ${money(remainingToCollect)}`;
                            })()}
                          </span>
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Payment Feedback Banners */}
                  {paymentError && (
                    <div className="mt-4 flex items-center gap-2 rounded-lg bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700 font-semibold">
                      <AlertCircle size={16} className="shrink-0" />
                      <span>{paymentError}</span>
                    </div>
                  )}

                  {paymentSuccess && (
                    <div className="mt-4 flex items-center gap-2 rounded-lg bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-800 font-semibold">
                      <Check size={16} className="shrink-0 text-emerald-600" />
                      <span>{paymentSuccess}</span>
                    </div>
                  )}

                  {paymentMethod === "cash" && (cashAmountPaid !== "" || cashChangeAmount !== null) && enteredCashAmount > cashRemainingDue && (
                    <div className="mt-4 flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 p-4">
                      <span className="text-sm font-semibold text-amber-800">{localizedText("Tiền trả lại khách", "Change due to guest")}</span>
                      <span className="text-lg font-bold text-amber-900">{money(displayCashChange)}</span>
                    </div>
                  )}
                </div>

                {/* Footer Payment Action */}
                <div className="mt-6 border-t border-slate-100 pt-4 flex items-center justify-end gap-3">
                  {checkoutReturnTarget.current && (
                    <button
                      type="button"
                      onClick={returnToCheckout}
                      className="mr-auto rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-100"
                    >
                      {localizedText("Quay lại đối soát checkout", "Return to checkout")}
                    </button>
                  )}
                  {canCancelSelectedBooking && (
                    <button
                      type="button"
                      onClick={() => {
                        setCancelReason("");
                        setCancelRefundMethod("BANK");
                        setCashRefundConfirmed(false);
                        setCancelRefundEmail("");
                        setCancelBankDetails({ bankName: "", bankCode: "", bankAccountName: "", bankAccountNumber: "" });
                        setCancelError("");
                        setShowCancelConfirmation(true);
                      }}
                      className="rounded-lg border border-rose-200 px-4 py-2 text-sm font-semibold text-rose-700 transition-colors hover:bg-rose-50"
                    >
                      {localizedText("Hủy booking", "Cancel booking")}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedBooking(null)}
                    className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50 transition-colors"
                  >
                    {localizedText("Đóng", "Close")}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handlePayBooking()}
                    disabled={paymentBlocked || isCreatingQr || isPayingCash || isCancelledBooking(selectedBooking)}
                    className={`flex items-center gap-2 rounded-lg px-5 py-2 text-sm font-semibold shadow-sm transition-all ${
                      paymentBlocked || isCancelledBooking(selectedBooking)
                        ? "bg-slate-200 text-slate-500 cursor-not-allowed border border-slate-300"
                        : paymentMethod === "cash"
                        ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                        : "bg-blue-600 hover:bg-blue-700 text-white"
                    }`}
                  >
                    {isCancelledBooking(selectedBooking) ? (
                      localizedText("Đơn đặt phòng đã bị hủy", "Booking has been cancelled")
                    ) : paymentBlocked ? (
                      (() => {
                        const finalAmount = selectedBookingTotal;
                        const paidAmount = Number(valueOf(selectedBooking, ["paidAmount", "amountPaid", "totalPaidAmount"]) ?? 0);
                        return paidAmount > finalAmount ? localizedText("Phải thanh toán cho khách hàng", "Refund due to guest") : localizedText("Đã thanh toán đủ số tiền", "Paid in full");
                      })()
                    ) : paymentMethod === "cash" ? (
                      <>
                        <Banknote size={16} />
                        {isPayingCash ? localizedText("Đang ghi nhận...", "Recording...") : localizedText("Xác nhận thu tiền mặt", "Confirm cash payment")}
                      </>
                    ) : (
                      <>
                        <CreditCard size={16} />
                        {isPayingCash ? localizedText("Đang ghi nhận...", "Recording...") : isCreatingQr ? localizedText("Đang tạo mã...", "Generating QR...") : localizedText("Tạo QR Thanh toán", "Generate payment QR")}
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {showCancelConfirmation && selectedBooking && (
        <div className="fixed inset-0 z-[70] grid place-items-center bg-slate-950/70 p-4 backdrop-blur-sm">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="cancel-booking-title"
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl"
          >
            <div className="flex items-start gap-3">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-rose-100 text-rose-700">
                <AlertCircle size={20} />
              </div>
              <div>
                <h3 id="cancel-booking-title" className="text-lg font-bold text-slate-900">
                  {localizedText("Xác nhận hủy booking", "Confirm booking cancellation")} {bookingId(selectedBooking)}
                </h3>
                <p className="mt-2 text-sm leading-6 text-slate-600">
                  {localizedText("Chọn cách hoàn tiền cho khách. Hoàn tiền mặt sẽ được ghi nhận ngay sau khi xác nhận đã giao tiền; hoàn vào tài khoản sẽ chờ quản lý duyệt và chuyển khoản.", "Choose how to refund the guest. Cash is recorded immediately after confirming it was handed over; bank refunds await manager approval and transfer.")}
                </p>
              </div>
            </div>

            <div aria-live="polite" className="mt-4">
              {(isLoadingCancellationPreview || isFetchingCancellationPreview) && !cancellationPreview && (
                <p className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-800">
                  {localizedText("Đang tính chính xác khoản hoàn theo chính sách hủy...", "Calculating the exact refund under the cancellation policy...")}
                </p>
              )}
              {isCancellationPreviewError && (
                <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
                  <span>{localizedText("Không thể xác minh số tiền hoàn. Chưa thể xác nhận hủy booking.", "Could not verify the refund amount. Cancellation cannot be confirmed yet.")}</span>
                  <button
                    type="button"
                    onClick={() => void refetchCancellationPreview()}
                    disabled={isFetchingCancellationPreview}
                    className="shrink-0 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                  >
                    {localizedText("Thử lại", "Retry")}
                  </button>
                </div>
              )}
              {!isLoadingCancellationPreview && !isFetchingCancellationPreview && !isCancellationPreviewError && !cancellationPreview && (
                <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
                  <span>{localizedText("Không nhận được bảng tính tiền hoàn từ máy chủ. Chưa thể xác nhận hủy booking.", "The server did not return a refund breakdown. Cancellation cannot be confirmed yet.")}</span>
                  <button
                    type="button"
                    onClick={() => void refetchCancellationPreview()}
                    className="shrink-0 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold"
                  >
                    {localizedText("Thử lại", "Retry")}
                  </button>
                </div>
              )}
              {cancellationPreview && (
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4">
                  <h4 className="font-semibold text-slate-900">
                    {localizedText("Đối chiếu khoản hoàn trước khi hủy", "Review refund before cancellation")}
                  </h4>
                  <dl className="mt-3 space-y-2 text-sm">
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-600">{localizedText("Tổng tiền khách đã thanh toán", "Total paid by guest")}</dt>
                      <dd className="font-medium text-slate-900">{refundMoney(cancellationPreview.paidAmount)}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-600">{localizedText("Tiền phòng trước phạt", "Room amount before penalty")}</dt>
                      <dd className="font-medium text-slate-900">
                        {refundMoney(Number(cancellationPreview.roomRefundAmount ?? 0) + Number(cancellationPreview.roomPenaltyAmount ?? 0))}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-600">{localizedText("Phạt hủy phòng", "Room cancellation penalty")}</dt>
                      <dd className="font-medium text-rose-700">−{refundMoney(cancellationPreview.roomPenaltyAmount)}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-600">{localizedText("Tiền phòng được hoàn", "Room refund")}</dt>
                      <dd className="font-medium text-slate-900">{refundMoney(cancellationPreview.roomRefundAmount)}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-600">{localizedText("Tiền dịch vụ được hoàn khi hủy", "Service refund on cancellation")}</dt>
                      <dd className="font-medium text-slate-900">{refundMoney(cancellationPreview.serviceRefundAmount)}</dd>
                    </div>
                    <div className="flex justify-between gap-3 border-t border-blue-200 pt-2">
                      <dt className="font-semibold text-slate-800">{localizedText("TỔNG SỐ TIỀN HOÀN", "TOTAL REFUND")}</dt>
                      <dd className="text-lg font-bold text-blue-700">{refundMoney(cancellationPreview.refundAmount)}</dd>
                    </div>
                  </dl>
                  <p className="mt-3 text-xs leading-5 text-slate-600">
                    {cancellationPreview.refundPolicy === "CANCEL_AT_LEAST_72_HOURS_BEFORE_CHECK_IN"
                      ? localizedText("Mốc áp dụng: hủy trước giờ nhận phòng từ 72 giờ trở lên — không phạt tiền phòng.", "Policy tier: cancellation at least 72 hours before check-in — no room penalty.")
                      : cancellationPreview.refundPolicy === "CANCEL_24_TO_72_HOURS_BEFORE_CHECK_IN"
                        ? localizedText("Mốc áp dụng: hủy trước giờ nhận phòng từ 24 đến dưới 72 giờ — phạt 50% tiền phòng được phân bổ.", "Policy tier: cancellation 24 to under 72 hours before check-in — 50% penalty on the allocated room payment.")
                        : localizedText("Mốc áp dụng: hủy dưới 24 giờ hoặc khách không đến — phạt 100% tiền phòng được phân bổ.", "Policy tier: cancellation under 24 hours before check-in or no-show — 100% penalty on the allocated room payment.")}{" "}
                    {localizedText("Tiền dịch vụ được hoàn theo phần thanh toán phân bổ; khoản phạt chỉ trừ vào tiền phòng.", "Service charges allocated from the payment are refunded; the penalty is deducted from the room portion only.")}{" "}
                    {localizedText("Thời gian còn lại đến giờ nhận phòng:", "Time until check-in:")}{" "}
                    <strong>{cancellationPreview.hoursBeforeCheckIn} {localizedText("giờ", "hours")}</strong>.
                  </p>
                  {cancellationPreview.refundAmount <= 0 && (
                    <p className="mt-2 rounded-lg bg-amber-100 px-3 py-2 text-xs font-semibold text-amber-900">
                      {localizedText("Không phát sinh khoản hoàn. Không giao tiền mặt cho khách.", "No refund is due. Do not hand cash to the guest.")}
                    </p>
                  )}
                </div>
              )}
            </div>

            <fieldset className="mt-5">
              <legend className="text-sm font-semibold text-slate-700">{localizedText("Phương thức hoàn tiền", "Refund method")}</legend>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 ${
                  cancelRefundMethod === "CASH" ? "border-emerald-300 bg-emerald-50" : "border-slate-200"
                }`}>
                  <input
                    type="radio"
                    name="cancelRefundMethod"
                    value="CASH"
                    checked={cancelRefundMethod === "CASH"}
                    onChange={() => {
                      setCancelRefundMethod("CASH");
                      setCashRefundConfirmed(false);
                    }}
                    className="mt-1 accent-emerald-600"
                  />
                  <span>
                    <span className="block text-sm font-semibold text-slate-800">{localizedText("Tiền mặt tại khách sạn", "Cash at hotel")}</span>
                    <span className="mt-0.5 block text-xs text-slate-500">{localizedText("Nhân viên giao tiền trực tiếp và xác nhận ngay.", "Hand cash directly to the guest and confirm immediately.")}</span>
                  </span>
                </label>
                <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 ${
                  cancelRefundMethod === "BANK" ? "border-blue-300 bg-blue-50" : "border-slate-200"
                }`}>
                  <input
                    type="radio"
                    name="cancelRefundMethod"
                    value="BANK"
                    checked={cancelRefundMethod === "BANK"}
                    onChange={() => {
                      setCancelRefundMethod("BANK");
                      setCashRefundConfirmed(false);
                    }}
                    className="mt-1 accent-blue-600"
                  />
                  <span>
                    <span className="block text-sm font-semibold text-slate-800">{localizedText("Chuyển khoản vào tài khoản", "Refund to bank account")}</span>
                    <span className="mt-0.5 block text-xs text-slate-500">{localizedText("Quản lý duyệt rồi nhân viên chuyển khoản; tiền thường về trong 1–3 ngày làm việc kể từ khi chuyển.", "After manager approval, staff send the transfer; funds usually arrive within 1–3 business days after it is sent.")}</span>
                  </span>
                </label>
              </div>
            </fieldset>

            <label className="mt-5 block text-sm font-semibold text-slate-700">
              {localizedText("Lý do hủy", "Cancellation reason")}
              <textarea
                rows={3}
                maxLength={500}
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                placeholder={localizedText("Nhập lý do để lưu vào yêu cầu hủy...", "Enter a reason to include in the cancellation request...")}
                className="mt-2 w-full resize-y rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal outline-none focus:border-rose-400"
              />
            </label>

            <div className="mt-4 rounded-xl border border-blue-100 bg-blue-50/50 p-4">
              {cancelRefundMethod === "BANK" && (
                <>
                  <p className="text-sm font-semibold text-slate-800">{localizedText("Thông tin tài khoản nhận hoàn", "Refund bank account")}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    {localizedText("Hỏi khách và nhập tại đây. Nếu khách vãng lai, nhập email để gửi xác nhận hủy và thông báo hoàn tiền. Nếu chưa có thông tin lúc hủy, có thể bổ sung trong trang Phê duyệt hoàn tiền.", "Ask the guest for these details and enter them here. For walk-in guests, enter an email to send the cancellation and refund updates. Details can also be added later on the Refund Approvals page.")}
                  </p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <BankSelectionField
                      bankName={cancelBankDetails.bankName}
                      bankCode={cancelBankDetails.bankCode}
                      onChange={(bankName, bankCode) =>
                        setCancelBankDetails((current) => ({ ...current, bankName, bankCode }))
                      }
                    />
                    <label className="text-xs font-semibold text-slate-600">
                      {localizedText("Tên chủ tài khoản", "Account holder name")}
                      <input
                        value={cancelBankDetails.bankAccountName}
                        onChange={(event) => setCancelBankDetails((current) => ({ ...current, bankAccountName: event.target.value }))}
                        maxLength={120}
                        placeholder={localizedText("Tên in trên tài khoản", "Name as shown on account")}
                        className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm font-normal outline-none focus:border-blue-400"
                      />
                    </label>
                    <label className="text-xs font-semibold text-slate-600">
                      {localizedText("Số tài khoản", "Account number")}
                      <input
                        inputMode="numeric"
                        value={cancelBankDetails.bankAccountNumber}
                        onChange={(event) => setCancelBankDetails((current) => ({ ...current, bankAccountNumber: event.target.value }))}
                        maxLength={50}
                        placeholder={localizedText("6–50 chữ số", "6–50 digits")}
                        className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm font-normal outline-none focus:border-blue-400"
                      />
                    </label>
                  </div>
                </>
              )}
              <label className={`${cancelRefundMethod === "BANK" ? "mt-3" : ""} block text-xs font-semibold text-slate-600`}>
                {localizedText("Email khách nhận thông báo", "Guest notification email")}
                <input
                  type="email"
                  value={cancelRefundEmail}
                  onChange={(event) => setCancelRefundEmail(event.target.value)}
                  maxLength={254}
                  placeholder="email@example.com"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm font-normal outline-none focus:border-blue-400"
                />
              </label>
              {cancelRefundMethod === "CASH" && (cancellationPreview?.refundAmount ?? 0) > 0 && (
                <label className="mt-3 flex items-start gap-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={cashRefundConfirmed}
                    onChange={(event) => setCashRefundConfirmed(event.target.checked)}
                    className="mt-0.5 accent-emerald-600"
                  />
                  {localizedText(
                    `Tôi đã giao đúng ${refundMoney(cancellationPreview?.refundAmount)} tiền mặt cho khách và xác nhận số tiền này.`,
                    `I handed exactly ${refundMoney(cancellationPreview?.refundAmount)} in cash to the guest and confirm this amount.`,
                  )}
                </label>
              )}
            </div>

            {cancelError && (
              <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
                <AlertCircle size={16} className="mt-0.5 shrink-0" />
                <span>{cancelError}</span>
              </div>
            )}

            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                disabled={isCancellingBooking}
                onClick={() => setShowCancelConfirmation(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60"
              >
                {localizedText("Quay lại", "Back")}
              </button>
              <button
                type="button"
                disabled={
                  isCancellingBooking
                  || !cancellationPreview
                  || cancellationPreview.bookingId !== bookingId(selectedBooking)
                  || isLoadingCancellationPreview
                  || isFetchingCancellationPreview
                  || isCancellationPreviewError
                  || (cancelRefundMethod === "CASH" && cancellationPreview.refundAmount > 0 && !cashRefundConfirmed)
                }
                onClick={() => void handleCancelSelectedBooking()}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isCancellingBooking ? localizedText("Đang hủy...", "Cancelling...") : localizedText("Xác nhận hủy", "Confirm cancellation")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* MODAL 2: MÃ QR THANH TOÁN (PAYOS IFRAME)   */}
      {/* ========================================== */}
      {showQrModal && checkoutUrl && selectedBooking && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-slate-950/75 p-4 backdrop-blur-md overflow-y-auto">
          <div className="my-4 w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl animate-in fade-in zoom-in duration-150">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-100 bg-white px-6 py-3.5">
              <div>
                <h3 className="text-lg font-bold text-slate-900">{localizedText("Thanh toán qua mã QR", "Pay by QR code")}</h3>
                <p className="text-xs text-slate-500">
                  {qrExpiresAt === null
                    ? localizedText("QR chuyển khoản dự phòng không tự hết hạn", "Fallback bank-transfer QR does not expire automatically")
                    : isPendingPaymentBooking
                      ? localizedText("Mã QR có hiệu lực đến khi hết thời gian giữ booking", "This QR code is valid until the booking hold expires")
                      : localizedText(
                          `Mã QR có hiệu lực trong ${branchTimeoutMinutes} phút sau khi tạo`,
                          `This QR code is valid for ${branchTimeoutMinutes} minutes after creation`,
                        )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowQrModal(false)}
                aria-label={localizedText("Đóng", "Close")}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-5">
            <div className="flex min-h-[360px] flex-col items-center justify-center gap-4 rounded-xl border border-slate-200 bg-slate-50 p-8 text-center">
                {isPaymentReceived ? (
                <div className="flex flex-col items-center justify-center gap-3 p-6 text-center">
                    <Check className={isCancelledAfterPayment ? "text-amber-500" : "text-emerald-500"} size={40} />
                    <p className="text-lg font-bold text-slate-900">
                      {isCancelledAfterPayment
                        ? localizedText("Đã nhận tiền sau khi booking bị hủy", "Payment received after the booking was cancelled")
                        : localizedText("Thanh toán đã được xác nhận", "Payment confirmed")}
                    </p>
                    <p className="max-w-md text-sm text-slate-500">
                      {isCancelledAfterPayment
                        ? localizedText("Booking không được khôi phục. Khoản tiền đã được chuyển vào quy trình kiểm tra hoàn tiền.", "The booking will not be restored. The payment has been sent for refund review.")
                        : localizedText("Hệ thống đã xác nhận giao dịch với PayOS.", "The transaction has been confirmed with PayOS.")}
                    </p>
                  </div>
                ) : qrExpiresAt !== null && qrSecondsLeft === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-3 p-6 text-center">
                    <AlertCircle className="text-rose-500" size={36} />
                    <p className="text-lg font-bold text-slate-900">
                      {localizedText("Link thanh toán đã hết hạn", "Payment link has expired")}
                    </p>
                    <p className="max-w-md text-sm text-slate-500">
                      {isPendingPaymentBooking
                        ? localizedText("Booking đã hết thời gian giữ và sẽ được tự động hủy. Không thể tạo link mới cho booking này.", "The booking hold has expired and the booking will be cancelled automatically. A new payment link cannot be created for this booking.")
                        : localizedText("Link thanh toán đã hết hạn. Vui lòng liên hệ nhân viên nếu cần hỗ trợ thanh toán.", "The payment link has expired. Contact staff if you need help with payment.")}
                    </p>
                  </div>
                ) : (
                  <>
                    {paymentQrValue ? (
                      /^https?:\/\//i.test(paymentQrValue) || /^data:image\//i.test(paymentQrValue) ? (
                        <img
                          src={paymentQrValue}
                          alt={localizedText("Mã QR thanh toán PayOS", "PayOS payment QR code")}
                          onError={() => {
                            setPaymentQrValue(null);
                            setPaymentError(localizedText("Không thể tải mã QR. Bạn vẫn có thể mở trang thanh toán PayOS.", "Could not load the QR code. You can still open the PayOS payment page."));
                          }}
                          className="h-64 w-64 max-w-full rounded-xl bg-white p-2 object-contain shadow-sm"
                        />
                      ) : (
                        <QRCodeSVG value={paymentQrValue} size={280} marginSize={2} level="M" className="max-w-full rounded-xl bg-white p-2 shadow-sm" />
                      )
                    ) : (
                      <>
                        <QrCode className="text-blue-600" size={40} />
                        <p className="max-w-md text-sm text-slate-600">
                          {paymentError || localizedText("Không thể hiển thị mã QR. Bạn vẫn có thể mở trang thanh toán PayOS.", "Could not display the QR code. You can still open the PayOS payment page.")}
                        </p>
                      </>
                    )}
                    {paymentQrValue && (
                      <p className="max-w-md text-sm text-slate-600">
                        {localizedText("Mở ứng dụng ngân hàng và quét mã QR để thanh toán.", "Open your banking app and scan the QR code to pay.")}
                      </p>
                    )}
                    <button
                      type="button"
                      onClick={() => window.location.assign(checkoutUrl)}
                      className="rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-800"
                    >
                      {localizedText("Mở trang thanh toán PayOS", "Open PayOS checkout")}
                    </button>
                  </>
                )}
              </div>
              {!isPaymentReceived && qrExpiresAt !== null && paymentStatus?.gatewayStatus && paymentStatus.gatewayStatus !== "PENDING" && (
                <p className={`mt-3 rounded-lg px-3 py-2 text-xs ${
                  paymentStatus.gatewayStatus === "UNAVAILABLE"
                    ? "bg-amber-50 text-amber-800"
                    : ["FAILED", "CANCELLED", "EXPIRED"].includes(paymentStatus.gatewayStatus)
                      ? "bg-rose-50 text-rose-700"
                      : paymentStatus.gatewayStatus === "UNDERPAID"
                        ? "bg-amber-50 text-amber-800"
                        : "bg-slate-50 text-slate-600"
                }`}>
                  {paymentStatus.gatewayStatus === "UNAVAILABLE"
                    ? localizedText("Chưa xác minh được giao dịch với PayOS. Vui lòng chờ hoặc liên hệ nhân viên; đừng chuyển khoản lại.", "PayOS could not verify the transaction yet. Please wait or contact staff; do not pay again.")
                    : paymentStatus.gatewayStatus === "UNDERPAID"
                      ? localizedText("PayOS ghi nhận thanh toán chưa đủ. Booking vẫn ở trạng thái chờ xác nhận.", "PayOS reports an underpayment. The booking is still awaiting confirmation.")
                      : ["FAILED", "CANCELLED", "EXPIRED"].includes(paymentStatus.gatewayStatus)
                        ? isPendingPaymentBooking
                          ? localizedText(`Trạng thái link PayOS: ${paymentStatus.gatewayStatus}. Booking hết hạn sẽ tự hủy; không thể tạo link mới sau khi booking bị hủy.`, `PayOS link status: ${paymentStatus.gatewayStatus}. The booking will be cancelled when its hold expires; no new link can be created after cancellation.`)
                          : localizedText(`Trạng thái link PayOS: ${paymentStatus.gatewayStatus}. Vui lòng liên hệ nhân viên để được hỗ trợ.`, `PayOS link status: ${paymentStatus.gatewayStatus}. Contact staff for assistance.`)
                        : localizedText(`Trạng thái PayOS: ${paymentStatus.gatewayStatus}`, `PayOS status: ${paymentStatus.gatewayStatus}`)}
                </p>
              )}

              {/* Bottom Footer */}
              <div className="mt-4 flex flex-col items-center justify-between gap-3 sm:flex-row border-t border-slate-100 pt-3">
                {qrExpiresAt !== null && (
                  <div className="flex items-center gap-2">
                    <span className="relative flex h-2.5 w-2.5">
                      {qrSecondsLeft > 0 && <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />}
                      <span className={`relative inline-flex rounded-full h-2.5 w-2.5 ${qrSecondsLeft > 0 ? "bg-amber-500" : "bg-rose-500"}`} />
                    </span>
                    <span className={`text-xs font-bold ${qrSecondsLeft > 0 ? "text-amber-600" : "text-rose-600"}`}>
                      {qrSecondsLeft > 0
                        ? `${localizedText("Thời gian còn lại", "Time remaining")}: ${qrTimeLabel}`
                        : localizedText("Link đã hết hạn", "Link expired")}
                    </span>
                  </div>
                )}

                <div className="flex items-center gap-3">
                  {qrSecondsLeft > 0 && checkoutReturnTarget.current && (
                    <button
                      type="button"
                      onClick={returnToCheckout}
                      className="rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700"
                    >
                      {localizedText("Đã thanh toán, quay lại checkout", "Paid, return to checkout")}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* MODAL 3: CHỈNH SỬA BOOKING                 */}
      {/* ========================================== */}
      {editingBooking && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 p-4 backdrop-blur-sm overflow-y-auto">
          <div className="my-8 max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
            {/* Modal Header */}
            <div className="flex items-start justify-between border-b border-slate-100 pb-4">
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-amber-600">{localizedText("Chỉnh sửa thông tin", "Edit booking")}</span>
                <h3 className="mt-1 text-xl font-bold text-slate-900">Booking {bookingId(editingBooking)}</h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingBooking(null)}
                aria-label={localizedText("Đóng", "Close")}
                className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            {/* Modal Form */}
            <div className="mt-5 space-y-4">
              {/* Customer Name */}
              <div>
                <label className="block text-xs font-bold uppercase text-slate-600 mb-1">{localizedText("Tên khách hàng", "Guest name")}</label>
                <input
                  type="text"
                  value={editCustomerName}
                  onChange={(e) => setEditCustomerName(e.target.value)}
                  className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:border-blue-400 transition-colors"
                />
              </div>

              {/* Status & Channel */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-600 mb-1">{localizedText("Trạng thái booking", "Booking status")}</label>
                  <select
                    value={editBookingStatus}
                    onChange={(e) => setEditBookingStatus(e.target.value)}
                    className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:border-blue-400 transition-colors"
                  >
                    <option value="PENDING">{localizedText("Đang chờ", "Pending")}</option>
                    <option value="CONFIRMED">{localizedText("Đã xác nhận", "Confirmed")}</option>
                    <option value="CHECKED_IN">{localizedText("Đã nhận phòng", "Checked in")}</option>
                    <option value="CHECKED_OUT">{localizedText("Đã trả phòng", "Checked out")}</option>
                    <option value="PAID">{localizedText("Đã thanh toán", "Paid")}</option>
                    <option value="CANCELLED">{localizedText("Đã hủy", "Cancelled")}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase text-slate-600 mb-1">{localizedText("Kênh đặt phòng", "Booking channel")}</label>
                  <select
                    value={editBookingChannel}
                    onChange={(e) => setEditBookingChannel(e.target.value)}
                    className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:border-blue-400 transition-colors"
                  >
                    <option value="OFFLINE">OFFLINE ({localizedText("Tại quầy", "Front desk")})</option>
                    <option value="ONLINE">ONLINE ({localizedText("Trực tuyến", "Online")})</option>
                    <option value="AGODA">AGODA</option>
                    <option value="BOOKING.COM">BOOKING.COM</option>
                    <option value="DIRECT">DIRECT ({localizedText("Trực tiếp", "Direct")})</option>
                  </select>
                </div>
              </div>

              {/* Pricing breakdown editable */}
              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-600 mb-1">{localizedText("Tiền phòng", "Room charges")} ({i18n.language.startsWith("en") ? "VND" : "đ"})</label>
                  <input
                    type="number"
                    min="0"
                    value={editRoomTotal}
                    onChange={(e) => setEditRoomTotal(e.target.value)}
                    className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:border-blue-400 transition-colors"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase text-slate-600 mb-1">{localizedText("Tiền dịch vụ", "Service charges")} ({i18n.language.startsWith("en") ? "VND" : "đ"})</label>
                  <input
                    type="number"
                    min="0"
                    value={editServiceTotal}
                    onChange={(e) => setEditServiceTotal(e.target.value)}
                    className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:border-blue-400 transition-colors"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase text-slate-600 mb-1">{localizedText("Giảm giá", "Discount")} ({i18n.language.startsWith("en") ? "VND" : "đ"})</label>
                  <input
                    type="number"
                    min="0"
                    value={editDiscountTotal}
                    onChange={(e) => setEditDiscountTotal(e.target.value)}
                    className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:border-blue-400 transition-colors"
                  />
                </div>
              </div>

              {/* Real-time Total Calculation preview */}
              <div className="flex items-center justify-between rounded-lg bg-slate-50 p-3 text-sm border border-slate-100">
                <span className="font-semibold text-slate-700">{localizedText("Tổng bill dự tính:", "Estimated bill total:")}</span>
                <span className="text-base font-bold text-blue-700">
                  {money(Math.max(0, (Number(editRoomTotal) || 0) + (Number(editServiceTotal) || 0) - (Number(editDiscountTotal) || 0)))}
                </span>
              </div>

              {/* Notes */}
              <div>
                <label className="block text-xs font-bold uppercase text-slate-600 mb-1">{localizedText("Ghi chú", "Notes")}</label>
                <textarea
                  rows={2}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder={localizedText("Ghi chú thêm về đơn đặt phòng...", "Add notes about the booking...")}
                  className="w-full rounded-lg border border-slate-200 p-3 text-sm outline-none focus:border-blue-400 transition-colors"
                />
              </div>

              {/* Feedback messages */}
              {editError && (
                <div className="flex items-center gap-2 rounded-lg bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700 font-semibold">
                  <AlertCircle size={16} className="shrink-0" />
                  <span>{editError}</span>
                </div>
              )}

              {editSuccess && (
                <div className="flex items-center gap-2 rounded-lg bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-800 font-semibold">
                  <Check size={16} className="shrink-0 text-emerald-600" />
                  <span>{editSuccess}</span>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="mt-6 border-t border-slate-100 pt-4 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setEditingBooking(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50 transition-colors"
              >
                {localizedText("Hủy", "Cancel")}
              </button>
              <button
                type="button"
                onClick={() => void handleSaveEdit()}
                disabled={isUpdatingBooking}
                className="flex items-center gap-2 rounded-lg bg-amber-600 px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-amber-700 transition-colors disabled:opacity-60"
              >
                <Save size={16} />
                {isUpdatingBooking ? localizedText("Đang lưu...", "Saving...") : localizedText("Lưu thay đổi", "Save changes")}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}