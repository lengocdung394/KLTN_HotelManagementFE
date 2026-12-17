import { useNavigate } from "react-router-dom";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bell, CheckCheck, LoaderCircle } from "lucide-react";
import { toast } from "@/components/ui/use-toast";
import { ToastAction } from "@/components/ui/toast";
import { useAppDispatch, useAppSelector } from "../store/hooks";
import { baseApi } from "../services/baseApi";
import {
  notificationApi,
  useGetNotificationsQuery,
  useGetNotificationSummaryQuery,
  useMarkAllNotificationsReadMutation,
  useMarkNotificationReadMutation,
  type NotificationRecord,
  type NotificationType,
} from "../services/notificationApi";
import { bindHotelSocketEvents, joinHotelRoom } from "../lib/socket";
import {
  formatEntityUpdateNotification,
  isCheckoutCompletionUpdate,
  isHousekeepingCompletionUpdate,
  formatRoomUpdateNotification,
  localizeNotificationDescription,
  localizeNotificationTitle,
} from "../lib/roomUpdateNotification";
import { localizedText } from "../i18n";
import { formatToastDescription } from "../lib/notificationFormatting";

const formatOccurredAt = (value: string) =>
  new Date(value).toLocaleString(localizedText("vi-VN", "en-US"), { dateStyle: "short", timeStyle: "short" });

const isNullableNumber = (value: unknown): value is number | null =>
  value === null || typeof value === "number";

const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

const toLiveNotification = (payload: unknown): NotificationRecord | null => {
  if (!payload || typeof payload !== "object") return null;

  const raw = payload as Record<string, unknown>;
  const id = Number(raw.id);
  const hotelId = raw.hotelId != null ? Number(raw.hotelId) : null;
  const type = String(raw.type || "") as NotificationType;
  const title = String(raw.title || "");
  const description = String(raw.description || "");
  const createdAt = raw.createdAt ? String(raw.createdAt) : new Date().toISOString();
  const referenceType = raw.referenceType ? String(raw.referenceType) : null;
  const referenceId = raw.referenceId ? String(raw.referenceId) : null;

  if (isNaN(id) || !title) return null;

  return {
    id,
    hotelId,
    type,
    title,
    description,
    createdAt,
    referenceType,
    referenceId,
    read: false,
  };
};

export default function NotificationBell() {
  useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const hotelId = useAppSelector((state) => state.auth.hotelId);
  const numericHotelId = hotelId ? Number(hotelId) : undefined;
  const listQueryArgs = numericHotelId ? { hotelId: numericHotelId, page: 0, size: 8 } : { page: 0, size: 8 };
  const summaryQueryArgs = numericHotelId ? { hotelId: numericHotelId } : undefined;
  const [isOpen, setIsOpen] = useState(false);
  const {
    data: pageResponse,
    isLoading,
    isError: isNotificationsError,
    refetch: refetchNotifications,
  } = useGetNotificationsQuery(listQueryArgs);
  const {
    data: summaryResponse,
    isError: isSummaryError,
    refetch: refetchSummary,
  } = useGetNotificationSummaryQuery(summaryQueryArgs);
  const [markRead, markReadState] = useMarkNotificationReadMutation();
  const [markAllRead, markAllState] = useMarkAllNotificationsReadMutation();
  const notifications = pageResponse?.result.content ?? [];
  const readCount = summaryResponse?.result.readCount ?? 0;
  const unreadCount = summaryResponse?.result.unreadCount ?? 0;

  useEffect(() => {
    joinHotelRoom(hotelId);
  }, [hotelId]);

  useEffect(() => {
    const handleRealtimeTrigger = () => {
      void refetchNotifications();
      void refetchSummary();
    };
    window.addEventListener("senviet_socket_notification_created", handleRealtimeTrigger);
    window.addEventListener("senviet_socket_new_booking", handleRealtimeTrigger);
    return () => {
      window.removeEventListener("senviet_socket_notification_created", handleRealtimeTrigger);
      window.removeEventListener("senviet_socket_new_booking", handleRealtimeTrigger);
    };
  }, [refetchNotifications, refetchSummary]);

  useEffect(
    () => bindHotelSocketEvents({
      onEmployeeChanged: () => {
        dispatch(baseApi.util.invalidateTags(["Staff"]));
      },
      onNotificationCreated: (payload) => {
        if (import.meta.env.DEV) {
          console.info("[NotificationBell] Received notification_created:", payload);
        }
        const incoming = toLiveNotification(payload);
        if (incoming) {
          dispatch(notificationApi.util.updateQueryData(
            "getNotifications",
            listQueryArgs,
            (draft) => {
              const page = draft.result;
              if (page.content.some((notification) => notification.id === incoming.id)) return;
              page.content.unshift(incoming);
              if (page.content.length > page.size) page.content.pop();
              page.totalElements += 1;
              page.totalPages = Math.ceil(page.totalElements / page.size);
            },
          ));
          dispatch(notificationApi.util.updateQueryData(
            "getNotificationSummary",
            summaryQueryArgs,
            (draft) => {
              const summary = draft.result;
              summary.totalCount += 1;
              summary.unreadCount += 1;
              summary.totalByType[incoming.type] = (summary.totalByType[incoming.type] ?? 0) + 1;
              summary.unreadByType[incoming.type] = (summary.unreadByType[incoming.type] ?? 0) + 1;

              if (incoming.hotelId !== null) {
                const branch = summary.branches.find((item) => item.hotelId === incoming.hotelId);
                if (branch) {
                  branch.totalCount += 1;
                  branch.unreadCount += 1;
                } else {
                  summary.branches.push({
                    hotelId: incoming.hotelId,
                    totalCount: 1,
                    readCount: 0,
                    unreadCount: 1,
                  });
                }
              }
            },
          ));
        }
        void refetchNotifications();
        void refetchSummary();
        if (payload && typeof payload === "object") {
          const notification = payload as {
            type?: unknown;
            title?: unknown;
            description?: unknown;
            referenceType?: unknown;
          };
          const notificationType = typeof notification.type === "string" ? notification.type : "SYSTEM";
          if (notification.type === "PROMOTION_CREATED" || notification.type === "PROMOTION_UPDATED") {
            dispatch(baseApi.util.invalidateTags(["Promotion"]));
          }
          if (
            notification.type === "BOOKING_CREATED"
            || notification.type === "BOOKING_UPDATED"
            || notification.type === "PAYMENT_RECEIVED"
            || notification.type === "BOOKING_CANCELLED"
            || notification.type === "BOOKING_REFUND_REQUESTED"
            || notification.type === "BOOKING_REFUND_COMPLETED"
          ) {
            dispatch(baseApi.util.invalidateTags(["Booking", "Room", "RefundCancellation", "CheckoutRefund"]));
          }
          if (
            notification.type === "BOOKING_CREATED"
            || notification.type === "BOOKING_UPDATED"
            || notification.type === "PAYMENT_RECEIVED"
            || notification.type === "BOOKING_CANCELLED"
            || notification.type === "BOOKING_REFUND_REQUESTED"
            || notification.type === "BOOKING_REFUND_COMPLETED"
            || notification.type === "PROMOTION_CREATED"
            || notification.type === "PROMOTION_UPDATED"
            || notification.type === "SERVICE_CREATED"
            || notification.type === "SERVICE_UPDATED"
            || notification.type === "ROOM_CREATED"
          ) {
            toast({
              title: typeof notification.title === "string"
                ? localizeNotificationTitle(notificationType, notification.title)
                : localizedText("Cập nhật booking", "Booking updated"),
              description: typeof notification.description === "string"
                ? localizeNotificationDescription(notificationType, notification.description)
                : "",
            });
          }
        }
      },
      onNewBookingNotification: () => {
        dispatch(baseApi.util.invalidateTags(["Notification", "Booking", "Room"]));
        void refetchNotifications();
        void refetchSummary();
      },
      onRoomUpdated: (payload) => {
        dispatch(baseApi.util.invalidateTags(["Room", "Notification"]));
        void refetchNotifications();
        void refetchSummary();
        if (!isHousekeepingCompletionUpdate(payload)) {
          const checkoutCompleted = isCheckoutCompletionUpdate(payload);
          toast({
            title: checkoutCompleted
              ? localizedText("Phòng vừa check-out", "Room checked out")
              : localizedText("Phòng được cập nhật", "Room updated"),
            description: formatRoomUpdateNotification(payload),
            ...(checkoutCompleted ? {
              action: (
                <ToastAction
                  altText={localizedText("Mở trang phân công dọn phòng", "Open housekeeping assignments")}
                  onClick={() => navigate("/staff?tab=tasks")}
                  className="h-9 border border-amber-950 bg-amber-900 px-3 text-xs font-bold text-white shadow-sm hover:bg-amber-950 focus:ring-amber-800"
                >
                  {localizedText("Mở phân công", "View assignments")}
                </ToastAction>
              ),
            } : {}),
          });
        }
      },
      onRoomPolicyUpdated: (payload) => {
        dispatch(baseApi.util.invalidateTags(["BranchRoomPolicy", "Notification"]));
        void refetchNotifications();
        void refetchSummary();
        const event = payload && typeof payload === "object"
          ? payload as Record<string, unknown>
          : {};
        const title = event.action === "CREATED"
          ? localizedText("Chính sách phòng mới", "New room policy")
          : localizedText("Chính sách phòng được cập nhật", "Room policy updated");
        toast({
          title,
          description: formatEntityUpdateNotification(payload, "Chính sách phòng"),
        });
      },
      onBuildingChanged: (payload) => {
        const event = payload && typeof payload === "object"
          ? payload as Record<string, unknown>
          : {};
        const data = event.data && typeof event.data === "object"
          ? event.data as Record<string, unknown>
          : {};
        const action = String(event.action ?? "").toUpperCase();
        const created = action === "CREATE" || action === "CREATED";
        const deleted = action === "DELETE" || action === "DELETED";
        const description = formatEntityUpdateNotification(
          event,
          `Tòa nhà${data.name ? ` ${String(data.name)}` : ""}`,
        );
        dispatch(baseApi.util.invalidateTags(["Notification"]));
        void refetchNotifications();
        void refetchSummary();
        toast({
          title: created
            ? localizedText("Tòa nhà mới được thêm", "New building added")
            : deleted
              ? localizedText("Tòa nhà vừa bị xóa", "Building deleted")
              : localizedText("Tòa nhà được cập nhật", "Building updated"),
          description,
        });
      },
      onFloorChanged: (payload) => {
        const event = payload && typeof payload === "object"
          ? payload as Record<string, unknown>
          : {};
        const data = event.data && typeof event.data === "object"
          ? event.data as Record<string, unknown>
          : {};
        const action = String(event.action ?? "").toUpperCase();
        const created = action === "CREATE" || action === "CREATED";
        const deleted = action === "DELETE" || action === "DELETED";
        const description = formatEntityUpdateNotification(
          event,
          `Tầng${data.floorNumber != null ? ` ${String(data.floorNumber)}` : ""}`,
        );
        dispatch(baseApi.util.invalidateTags(["Notification"]));
        void refetchNotifications();
        void refetchSummary();
        toast({
          title: created
            ? localizedText("Tầng mới được thêm", "New floor added")
            : deleted
              ? localizedText("Tầng vừa bị xóa", "Floor deleted")
              : localizedText("Tầng được cập nhật", "Floor updated"),
          description,
        });
      },
      onServiceChanged: () => {
        dispatch(baseApi.util.invalidateTags(["Notification"]));
      },
    }),
    [dispatch, navigate, refetchNotifications, refetchSummary],
  );

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        className="relative flex h-10 w-10 items-center justify-center rounded-full border border-slate-200/90 bg-white text-slate-600 transition hover:bg-slate-100 hover:text-blue-700"
        aria-label={`${localizedText("Thông báo", "Notifications")}${unreadCount
          ? localizedText(`, ${unreadCount} chưa đọc`, `, ${unreadCount} unread`)
          : ""}`}
        aria-expanded={isOpen}
      >
        <Bell size={20} />
        {unreadCount > 0 && (
          <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-xs font-bold leading-none text-white ring-2 ring-white">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <section className="absolute right-0 top-11 z-50 w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
          <header className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                {localizedText("Thông báo", "Notifications")}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {localizedText(
                  `${readCount} đã đọc · ${unreadCount} chưa đọc`,
                  `${readCount} read · ${unreadCount} unread`,
                )}
              </p>
            </div>
            <button
              type="button"
              disabled={unreadCount === 0 || markAllState.isLoading}
              onClick={() => {
                void markAllRead().unwrap().catch(() => {
                  toast({
                    variant: "destructive",
                    title: localizedText("Không thể cập nhật thông báo", "Could not update notifications"),
                    description: localizedText("Vui lòng thử lại.", "Please try again."),
                  });
                });
              }}
              className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold text-blue-700 transition hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {markAllState.isLoading ? <LoaderCircle size={14} className="animate-spin" /> : <CheckCheck size={14} />}
              {localizedText("Đọc tất cả", "Mark all as read")}
            </button>
          </header>
          <div className="max-h-[min(28rem,70vh)] overflow-y-auto">
            {(isSummaryError || isNotificationsError) && notifications.length === 0 ? (
              <p role="alert" className="px-4 py-8 text-center text-sm text-rose-600">
                {localizedText(
                  "Không thể tải thông báo. Vui lòng thử lại sau.",
                  "Could not load notifications. Please try again later.",
                )}
              </p>
            ) : isLoading ? (
              <div className="flex items-center justify-center gap-2 px-4 py-10 text-sm text-slate-500">
                <LoaderCircle size={16} className="animate-spin" />
                {localizedText("Đang tải thông báo...", "Loading notifications...")}
              </div>
            ) : notifications.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-slate-500">
                {localizedText("Chưa có thông báo nào.", "No notifications yet.")}
              </p>
            ) : notifications.map((notification) => (
              <button
                type="button"
                key={notification.id}
                onClick={() => {
                  if (!notification.read) {
                    void markRead(notification.id).unwrap().catch(() => {
                      toast({
                        variant: "destructive",
                        title: localizedText("Không thể cập nhật thông báo", "Could not update notifications"),
                        description: localizedText("Vui lòng thử lại.", "Please try again."),
                      });
                    });
                  }
                  setIsOpen(false);
                  if (
                    notification.referenceType === "HOUSEKEEPING_TASK"
                    || notification.type === "HOUSEKEEPING_TASK_ASSIGNED"
                    || notification.type === "HOUSEKEEPING_TASK_REASSIGNED"
                    || notification.type === "HOUSEKEEPING_TASK_COMPLETED"
                  ) {
                    navigate("/staff?tab=tasks");
                  } else if (
                    notification.type === "BOOKING_REFUND_REQUESTED"
                    || notification.type === "BOOKING_REFUND_COMPLETED"
                  ) {
                    navigate("/refund-approvals");
                  } else if (
                    notification.type === "BOOKING_CREATED"
                    || notification.type === "BOOKING_UPDATED"
                    || notification.type === "PAYMENT_RECEIVED"
                    || notification.type === "BOOKING_CANCELLED"
                  ) {
                    navigate("/booking-list");
                  } else if (
                    notification.type === "PROMOTION_CREATED"
                    || notification.type === "PROMOTION_UPDATED"
                  ) {
                    navigate("/promotions");
                  } else if (
                    notification.type === "SERVICE_CREATED"
                    || notification.type === "SERVICE_UPDATED"
                  ) {
                    navigate("/services");
                  }
                }}
                className={`block w-full border-b border-slate-100 px-4 py-3 text-left transition last:border-b-0 hover:bg-slate-50 ${
                  notification.read ? "bg-white" : "bg-blue-50/60"
                }`}
                disabled={markReadState.isLoading}
              >
                <span className="flex items-start gap-2.5">
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${notification.read ? "bg-transparent" : "bg-blue-600"}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-slate-800">
                      {localizeNotificationTitle(notification.type, notification.title)}
                    </span>
                    <span className="mt-1 block whitespace-pre-line text-xs leading-5 text-slate-600">
                      {formatToastDescription(localizeNotificationDescription(notification.type, notification.description))}
                    </span>
                    <span className="mt-1.5 block text-xs text-slate-400">{formatOccurredAt(notification.createdAt)}</span>
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
