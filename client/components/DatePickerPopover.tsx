import { useEffect, useMemo, useState } from "react";
import { CalendarDays, Check, ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

interface DatePickerPopoverProps {
  value?: Date;
  onChange: (date: Date | undefined) => void;
  onMonthChange?: (month: Date) => void;
  placeholder?: string;
  buttonClassName?: string;
  align?: "start" | "center" | "end";
  label?: string;
  minDate?: Date;
  maxDate?: Date;
  highlightDates?: Array<Date | string>;
  highlightDateMarkers?: Record<string, Array<"ROOM" | "SERVICE" | "TOTAL">>;
  iconOnly?: boolean;
}

const normalizeCalendarDateKey = (value: Date | string) => {
  if (value instanceof Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  }

  if (typeof value !== "string") return "";

  const trimmed = value.trim();
  if (!trimmed) return "";

  const isoMatch = trimmed.match(/^\d{4}-\d{2}-\d{2}/);
  const dateFromIso = isoMatch ? isoMatch[0] : trimmed.split("T")[0];
  if (dateFromIso && /^\d{4}-\d{2}-\d{2}$/.test(dateFromIso)) {
    return dateFromIso;
  }

  const slashMatch = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (slashMatch) {
    const [, day, month, year] = slashMatch;
    return `${year}-${String(Number(month)).padStart(2, "0")}-${String(Number(day)).padStart(2, "0")}`;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return "";
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
};

export const isCalendarMonthOutsideDateRange = (month: Date, minDate?: Date, maxDate?: Date) => {
  const monthStart = new Date(month.getFullYear(), month.getMonth(), 1);
  const monthEnd = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const minDay = minDate && new Date(minDate.getFullYear(), minDate.getMonth(), minDate.getDate());
  const maxDay = maxDate && new Date(maxDate.getFullYear(), maxDate.getMonth(), maxDate.getDate());

  return Boolean((minDay && monthEnd < minDay) || (maxDay && monthStart > maxDay));
};

export default function DatePickerPopover({
  value,
  onChange,
  onMonthChange,
  placeholder,
  buttonClassName,
  align = "end",
  label,
  minDate,
  maxDate,
  highlightDates = [],
  highlightDateMarkers = {},
  iconOnly = false,
}: DatePickerPopoverProps) {
  const { i18n, t } = useTranslation();
  const resolvedPlaceholder = placeholder ?? (i18n.language.startsWith("en") ? "Select date" : "Chọn ngày");
  const weekDays = i18n.language.startsWith("en")
    ? ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"]
    : ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
  const [open, setOpen] = useState(false);
  const [pickerMonth, setPickerMonth] = useState(() => {
    const current = value ?? new Date();
    return new Date(current.getFullYear(), current.getMonth(), 1);
  });

  useEffect(() => {
    if (!value) return;
    setPickerMonth(new Date(value.getFullYear(), value.getMonth(), 1));
  }, [value?.getTime()]);

  const pickerMonthLabel = useMemo(
    () =>
      pickerMonth.toLocaleDateString(i18n.language.startsWith("en") ? "en-US" : "vi-VN", {
        month: "long",
        year: "numeric",
      }),
    [i18n.language, pickerMonth],
  );

  const highlightDateKeys = useMemo(() => {
    const keys = new Set<string>();

    highlightDates.forEach((dateValue) => {
      if (!dateValue) return;

      const date = typeof dateValue === "string"
        ? dateValue.trim()
        : dateValue instanceof Date
          ? dateValue
          : null;

      if (!date) return;

      const normalizedKey = normalizeCalendarDateKey(date);
      if (!normalizedKey) return;

      keys.add(normalizedKey);
    });

    return keys;
  }, [highlightDates]);

  const pickerYear = pickerMonth.getFullYear();
  const pickerMonthIndex = pickerMonth.getMonth();
  const firstDayOfMonth = new Date(pickerYear, pickerMonthIndex, 1).getDay();
  const daysInMonth = new Date(pickerYear, pickerMonthIndex + 1, 0).getDate();
  const today = new Date();
  const previousMonth = new Date(pickerYear, pickerMonthIndex - 1, 1);
  const isPreviousMonthOutsideDateRange = isCalendarMonthOutsideDateRange(previousMonth, minDate, maxDate);
  const selectedDateLabel = value?.toLocaleDateString(
    i18n.language.startsWith("en") ? "en-US" : "vi-VN",
    { day: "2-digit", month: "2-digit", year: "numeric" },
  );
  const accessibleLabel = selectedDateLabel ? `${resolvedPlaceholder}: ${selectedDateLabel}` : resolvedPlaceholder;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={
            buttonClassName ??
            "flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 transition hover:border-blue-300 hover:text-blue-600"
          }
          aria-label={accessibleLabel}
          title={accessibleLabel}
        >
          <CalendarDays size={16} className="text-blue-600" />
          {!iconOnly && <span>{label ? `${label}: ` : ""}{selectedDateLabel ?? resolvedPlaceholder}</span>}
        </button>
      </PopoverTrigger>

      <PopoverContent
        side="bottom"
        align={align}
        sideOffset={8}
        className="w-[min(19rem,calc(100vw-2rem))] rounded-[1.25rem] border border-slate-200 bg-white p-3 shadow-[0_18px_45px_rgba(15,23,42,0.12)]"
      >
        <div className="flex items-center justify-between pb-3">
          <button
            type="button"
            disabled={isPreviousMonthOutsideDateRange}
            onClick={() => {
              setPickerMonth(previousMonth);
              onMonthChange?.(previousMonth);
            }}
            className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700"
            aria-label={i18n.language.startsWith("en") ? "Previous month" : "Tháng trước"}
          >
            <ChevronLeft size={16} />
          </button>

          <p className="text-sm font-bold capitalize text-slate-800">{pickerMonthLabel}</p>

          <button
            type="button"
            onClick={() => {
              const nextMonth = new Date(pickerYear, pickerMonthIndex + 1, 1);
              setPickerMonth(nextMonth);
              onMonthChange?.(nextMonth);
            }}
            className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700"
            aria-label={i18n.language.startsWith("en") ? "Next month" : "Tháng sau"}
          >
            <ChevronRight size={16} />
          </button>
        </div>

        <div className="grid grid-cols-7 gap-1 text-center text-xs font-bold uppercase tracking-[0.08em] text-slate-400">
          {weekDays.map((day) => (
            <span key={day} className="py-1">
              {day}
            </span>
          ))}
        </div>

        <div className="mt-1 grid grid-cols-7 gap-1">
          {Array.from({ length: firstDayOfMonth }, (_, index) => (
            <span key={`empty-${index}`} className="h-9 w-9" />
          ))}

          {Array.from({ length: daysInMonth }, (_, index) => {
            const day = index + 1;
            const date = new Date(pickerYear, pickerMonthIndex, day);
            const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
            const isSelected = value && date.toDateString() === value.toDateString();
            const isToday = date.toDateString() === today.toDateString();
            const isOutsideDateRange = Boolean(
              (minDate && date < new Date(minDate.getFullYear(), minDate.getMonth(), minDate.getDate()))
              || (maxDate && date > new Date(maxDate.getFullYear(), maxDate.getMonth(), maxDate.getDate())),
            );
            const markers = [...new Set(highlightDateMarkers[dateKey] ?? [])];
            const isHighlighted = highlightDateKeys.has(dateKey) || markers.length > 0;
            const markerColors = {
              ROOM: "bg-blue-600",
              SERVICE: "bg-amber-500",
              TOTAL: "bg-emerald-600",
            };

            return (
              <button
                key={day}
                type="button"
                disabled={isOutsideDateRange}
                onClick={() => {
                  onChange(date);
                  setPickerMonth(new Date(date.getFullYear(), date.getMonth(), 1));
                  setOpen(false);
                }}
                className={`relative grid h-9 w-9 place-items-center rounded-lg text-xs font-medium transition ${
                  isOutsideDateRange
                    ? "cursor-not-allowed text-slate-300"
                    : isSelected
                    ? "bg-blue-600 text-white shadow-sm"
                    : isHighlighted
                      ? "border border-emerald-300 bg-emerald-100 font-bold text-emerald-800 shadow-sm"
                      : isToday
                        ? "border border-blue-200 bg-blue-50 font-bold text-blue-700"
                        : "text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                }`}
              >
                {day}
                {markers.length > 0 && (
                  <span aria-hidden="true" className="absolute bottom-1 flex items-center gap-0.5">
                    {markers.map((marker) => (
                      <span key={marker} className={`h-1 w-1 rounded-full ${markerColors[marker]}`} />
                    ))}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => {
            const current = new Date();
            onChange(current);
            const nextMonth = new Date(current.getFullYear(), current.getMonth(), 1);
            setPickerMonth(nextMonth);
            onMonthChange?.(nextMonth);
            setOpen(false);
          }}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-blue-50 py-2 text-xs font-semibold text-blue-700 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Check size={14} />
          {i18n.language.startsWith("en") ? "Today" : "Hôm nay"}
        </button>
      </PopoverContent>
    </Popover>
  );
}
