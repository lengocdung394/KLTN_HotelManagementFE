import { useEffect, useState } from "react";
import { Clock, LoaderCircle, Save } from "lucide-react";
import {
  useGetCurrentBranchSettingsQuery,
  useUpdateCurrentBranchSettingsMutation,
} from "../services/branchHotelApi";
import { useAppSelector } from "../store/hooks";
import { localizedText } from "../i18n";

const MIN_TIMEOUT = 1;
const MAX_TIMEOUT = 1440;

const extractErrorMessage = (error: unknown) => {
  if (!error || typeof error !== "object") {
    return localizedText(
      "Không thể cập nhật thời gian chờ thanh toán.",
      "Could not update payment timeout.",
    );
  }
  const value = error as {
    data?: { message?: string; error?: string } | string;
    message?: string;
  };
  if (typeof value.data === "string") return value.data;
  return (
    value.data?.message ??
    value.data?.error ??
    value.message ??
    localizedText(
      "Không thể cập nhật thời gian chờ thanh toán.",
      "Could not update payment timeout.",
    )
  );
};

export default function BranchPaymentTimeoutSettings() {
  const { hotelId, hotelName, roles } = useAppSelector((state) => state.auth);
  const canEdit = roles.includes("ROLE_ADMIN") || roles.includes("ROLE_MANAGER");
  const { data: settings, isLoading } = useGetCurrentBranchSettingsQuery(undefined, {
    skip: !hotelId || !canEdit,
  });
  const [updateSettings, { isLoading: isSaving }] = useUpdateCurrentBranchSettingsMutation();
  const [minutesInput, setMinutesInput] = useState("5");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (settings?.paymentTimeoutMinutes) {
      setMinutesInput(String(settings.paymentTimeoutMinutes));
    }
  }, [settings?.paymentTimeoutMinutes]);

  if (!hotelId || !canEdit) {
    return null;
  }

  const handleSave = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setSaved(false);
    const parsed = Number(minutesInput.trim());
    if (!Number.isInteger(parsed) || parsed < MIN_TIMEOUT || parsed > MAX_TIMEOUT) {
      setError(
        localizedText(
          `Vui lòng nhập số nguyên từ ${MIN_TIMEOUT} đến ${MAX_TIMEOUT} phút.`,
          `Please enter a whole number between ${MIN_TIMEOUT} and ${MAX_TIMEOUT} minutes.`,
        ),
      );
      return;
    }
    try {
      const updated = await updateSettings({ paymentTimeoutMinutes: parsed }).unwrap();
      setMinutesInput(String(updated.paymentTimeoutMinutes));
      setSaved(true);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  return (
    <section className="mt-6 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
      <form onSubmit={(e) => void handleSave(e)} className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Clock size={18} className="text-blue-600" />
            <h3 className="font-bold text-slate-900">
              {localizedText("Thời gian chờ thanh toán booking", "Booking payment timeout")}
            </h3>
          </div>
          <p className="text-sm text-slate-500">
            {localizedText(
              `Thiết lập thời gian giữ phòng tạm thời khi chờ khách thanh toán online tại chi nhánh ${settings?.hotelName || hotelName || "hiện tại"} (1–1440 phút, mặc định 5 phút).`,
              `Set temporary room hold duration while awaiting online payment for ${settings?.hotelName || hotelName || "this branch"} (1–1440 minutes, default 5 minutes).`,
            )}
          </p>
          {error && (
            <p role="alert" className="pt-1 text-xs font-medium text-rose-600">
              {error}
            </p>
          )}
          {saved && !error && (
            <p className="pt-1 text-xs font-medium text-emerald-600">
              {localizedText(
                `Đã lưu thời gian chờ thanh toán: ${minutesInput} phút.`,
                `Saved payment timeout: ${minutesInput} minutes.`,
              )}
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              min={MIN_TIMEOUT}
              max={MAX_TIMEOUT}
              step={1}
              disabled={isLoading || isSaving}
              value={minutesInput}
              onChange={(e) => {
                setMinutesInput(e.target.value);
                setError("");
                setSaved(false);
              }}
              aria-label={localizedText("Thời gian chờ thanh toán (phút)", "Payment timeout (minutes)")}
              className="h-10 w-24 rounded-lg border border-slate-200 px-3 text-right text-sm font-semibold text-slate-900 outline-none focus:border-blue-400 disabled:bg-slate-50"
            />
            <span className="text-sm font-medium text-slate-600">
              {localizedText("phút", "mins")}
            </span>
          </div>
          <button
            type="submit"
            disabled={isLoading || isSaving}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
          >
            {isSaving ? <LoaderCircle size={15} className="animate-spin" /> : <Save size={15} />}
            {isSaving ? localizedText("Đang lưu...", "Saving...") : localizedText("Lưu", "Save")}
          </button>
        </div>
      </form>
    </section>
  );
}
