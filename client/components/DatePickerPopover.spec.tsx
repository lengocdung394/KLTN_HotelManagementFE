import { describe, expect, it } from "vitest";
import { isCalendarMonthOutsideDateRange } from "./DatePickerPopover";

describe("isCalendarMonthOutsideDateRange", () => {
  it("allows navigating to a past month within the selected date range", () => {
    expect(isCalendarMonthOutsideDateRange(new Date(2026, 1, 1), undefined, new Date(2026, 1, 12))).toBe(false);
  });

  it("blocks months that do not overlap the allowed date range", () => {
    expect(isCalendarMonthOutsideDateRange(new Date(2026, 1, 1), new Date(2026, 2, 1))).toBe(true);
    expect(isCalendarMonthOutsideDateRange(new Date(2026, 3, 1), undefined, new Date(2026, 2, 31))).toBe(true);
  });
});
