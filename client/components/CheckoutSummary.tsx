import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { localizedText } from "../i18n";
import { formatVnd } from "../lib/currency";

export type CheckoutSummaryRoom = {
  id: string;
  label: string;
  roomAmount?: number;
  roomPaid?: boolean;
  bookingId?: string;
  remainingAmount?: number;
  surplusAmount?: number;
  services?: { name: string; quantity: number; amount: number }[];
  earlyCheckInFee?: number;
  lateFee?: number;
  otherSurcharges?: number;
  savedOtherSurcharges?: number;
  otherSurchargeReason?: string;
  lateFeeIncludedInRemainingAmount?: boolean;
};

export type CheckoutSurchargeRoom = Pick<CheckoutSummaryRoom, "id" | "label" | "otherSurcharges" | "otherSurchargeReason">;

type CheckoutSummaryProps = {
  rooms: CheckoutSummaryRoom[];
  compact?: boolean;
  showRoomBreakdown?: boolean;
  showTotal?: boolean;
  onOtherSurchargeChange?: (roomId: string, amount: number, reason: string) => void;
};

const formatMoney = (amount: number, language: string) => formatVnd(amount, language);

export const getCheckoutOutstandingAmount = (rooms: CheckoutSummaryRoom[]) => {
  const roomsByBooking = new Map<string, CheckoutSummaryRoom[]>();
  rooms.forEach((room) => {
    const key = room.bookingId ? `booking:${room.bookingId}` : `room:${room.id}`;
    roomsByBooking.set(key, [...(roomsByBooking.get(key) ?? []), room]);
  });
  return [...roomsByBooking.values()].reduce((sum, bookingRooms) => {
    const balance = bookingRooms.find((room) =>
      room.remainingAmount !== undefined && Number.isFinite(room.remainingAmount),
    )?.remainingAmount;
    if (balance !== undefined) {
      const additions = bookingRooms.reduce((roomSum, room) => {
        const lateFee = room.lateFeeIncludedInRemainingAmount ? 0 : Math.max(0, room.lateFee || 0);
        const surchargeDelta = (room.otherSurcharges || 0) - (room.savedOtherSurcharges ?? room.otherSurcharges ?? 0);
        return roomSum + lateFee + surchargeDelta;
      }, 0);
      return sum + Math.max(0, balance + additions);
    }
    return sum + bookingRooms.reduce((roomSum, room) => {
      const roomAmount = room.roomPaid ? 0 : room.roomAmount || 0;
      const serviceAmount = (room.services || []).reduce((serviceSum, service) => serviceSum + service.amount, 0);
      return roomSum + roomAmount + serviceAmount + (room.earlyCheckInFee || 0) + (room.lateFee || 0) + (room.otherSurcharges || 0);
    }, 0);
  }, 0);
};

export const getCheckoutSurplusAmount = (rooms: CheckoutSummaryRoom[]) => {
  const surplusByBooking = new Map<string, number>();
  const surchargeDeltaByBooking = new Map<string, number>();
  rooms.forEach((room) => {
    const bookingKey = room.bookingId ? `booking:${room.bookingId}` : `room:${room.id}`;
    if (!surplusByBooking.has(bookingKey)) surplusByBooking.set(bookingKey, Math.max(0, room.surplusAmount || 0));
    const delta = (room.otherSurcharges || 0) - (room.savedOtherSurcharges ?? room.otherSurcharges ?? 0);
    surchargeDeltaByBooking.set(bookingKey, (surchargeDeltaByBooking.get(bookingKey) || 0) + delta);
  });
  return [...surplusByBooking].reduce((sum, [bookingKey, surplus]) =>
    sum + Math.max(0, surplus - (surchargeDeltaByBooking.get(bookingKey) || 0)), 0);
};

export function CheckoutSurchargeEditor({
  rooms,
  onChange,
}: {
  rooms: CheckoutSurchargeRoom[];
  onChange: (roomId: string, amount: number, reason: string) => void;
}) {
  return <div className="space-y-3">
    {rooms.map((room) => <div key={room.id} className="grid gap-2 rounded-lg border border-amber-100 bg-amber-50/40 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <label className="text-xs font-medium text-slate-600">
        {localizedText(`Phí hư hỏng · ${room.label} (VNĐ)`, `Damage fee · ${room.label} (VND)`)}
        <input
          type="number"
          min="0"
          step="1"
          value={room.otherSurcharges || 0}
          onChange={(event) => onChange(room.id, Math.max(0, Number(event.target.value) || 0), room.otherSurchargeReason || "")}
          className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900"
        />
      </label>
      <label className="text-xs font-medium text-slate-600">
        {localizedText("Lý do phụ thu", "Surcharge reason")}
        <input
          type="text"
          maxLength={500}
          value={room.otherSurchargeReason || ""}
          onChange={(event) => onChange(room.id, room.otherSurcharges || 0, event.target.value)}
          placeholder={localizedText("Ví dụ: Bể ly thủy tinh", "e.g. Broken glass")}
          className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900"
        />
      </label>
    </div>)}
  </div>;
}

export default function CheckoutSummary({ rooms, compact = false, showRoomBreakdown = true, showTotal = true, onOtherSurchargeChange }: CheckoutSummaryProps) {
  const { i18n } = useTranslation();
  const language = i18n.language;
  const hasRemainingAmount = rooms.some((room) => room.remainingAmount !== undefined);
  const total = useMemo(() => getCheckoutOutstandingAmount(rooms), [rooms]);
  const surplus = useMemo(() => getCheckoutSurplusAmount(rooms), [rooms]);

  return <div className={compact ? "space-y-2" : "space-y-3"}>
    {showRoomBreakdown && rooms.map((room) => {
      const roomAmount = room.roomPaid ? 0 : room.roomAmount || 0;
      const serviceAmount = (room.services || []).reduce((sum, service) => sum + service.amount, 0);
      const amount = roomAmount + serviceAmount + (room.earlyCheckInFee || 0) + (room.lateFee || 0) + (room.otherSurcharges || 0);
      return <div key={room.id} className={`rounded-lg ${compact ? "bg-slate-50 px-3 py-2.5" : "border border-slate-200 p-3"}`}>
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="min-w-0">
            <span className="block truncate font-semibold text-slate-700">{room.label}</span>
            {!room.roomPaid && roomAmount > 0 && <span className="mt-1 block text-xs text-slate-500">{localizedText("Tiền phòng", "Room charge")}: {formatMoney(roomAmount, language)}</span>}
            {serviceAmount > 0 && <span className="mt-1 block text-xs text-slate-500">{localizedText("Dịch vụ", "Services")}: {formatMoney(serviceAmount, language)}</span>}
            {(room.earlyCheckInFee || 0) > 0 && <span className="mt-1 block text-xs text-slate-500">{localizedText("Phụ thu check-in sớm", "Early check-in surcharge")}: {formatMoney(room.earlyCheckInFee || 0, language)}</span>}
            {(room.lateFee || 0) > 0 && <span className="mt-1 block text-xs text-slate-500">{localizedText("Phụ thu check-out trễ", "Late check-out surcharge")}: {formatMoney(room.lateFee || 0, language)}</span>}
            {(room.otherSurcharges || 0) > 0 && <span className="mt-1 block text-xs text-slate-500">{localizedText("Phụ thu khác", "Other surcharges")}: {formatMoney(room.otherSurcharges || 0, language)}</span>}
            {(room.otherSurcharges || 0) > 0 && room.otherSurchargeReason && <span className="mt-1 block text-xs text-slate-500">{room.otherSurchargeReason}</span>}
          </span>
          <strong className="shrink-0 text-slate-900">{formatMoney(amount, language)}</strong>
        </div>
        {onOtherSurchargeChange && <div className="mt-3">
          <CheckoutSurchargeEditor rooms={[room]} onChange={onOtherSurchargeChange} />
        </div>}
      </div>;
    })}
    {showTotal && <div className={`flex items-center justify-between gap-3 rounded-lg border border-blue-100 bg-blue-50/80 ${compact ? "px-3 py-3" : "px-4 py-3.5"}`}>
      <span className="text-sm font-semibold text-slate-700">{hasRemainingAmount ? localizedText("Còn phải thanh toán", "Balance due") : localizedText("Tổng cần thanh toán", "Total due")}</span>
      <strong className="shrink-0 text-lg font-bold tabular-nums text-blue-700">{formatMoney(total, language)}</strong>
    </div>}
    {surplus > 0 && <div className="flex items-center justify-between text-sm">
      <span className="font-semibold text-amber-800">{localizedText("Khách sạn cần hoàn", "Refund due to guest")}</span>
      <strong className="text-amber-800">{formatMoney(surplus, language)}</strong>
    </div>}
  </div>;
}