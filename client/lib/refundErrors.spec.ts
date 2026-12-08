import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

let i18n: (typeof import("../i18n"))["default"];
let localizeRefundErrorMessage: (typeof import("./refundErrors"))["localizeRefundErrorMessage"];
let originalLanguage: string;

beforeAll(async () => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  const i18nModule = await import("../i18n");
  const refundErrorsModule = await import("./refundErrors");
  i18n = i18nModule.default;
  localizeRefundErrorMessage = refundErrorsModule.localizeRefundErrorMessage;
  originalLanguage = i18n.language;
});

afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await i18n.changeLanguage(originalLanguage);
});

describe("localizeRefundErrorMessage", () => {
  it("translates known backend refund errors", () => {
    expect(localizeRefundErrorMessage("Cần ghi lý do khi từ chối hoàn tiền"))
      .toBe("Enter a reason for rejecting the refund.");
    expect(localizeRefundErrorMessage("Số tiền hoàn đã thay đổi kể từ lúc xem trước; booking chưa bị hủy. Vui lòng tải lại thông tin hoàn tiền và xác nhận lại."))
      .toBe("The refund amount changed since the preview. The booking was not cancelled; reload the refund details and confirm again.");
  });

  it("leaves unknown backend messages intact", () => {
    expect(localizeRefundErrorMessage("Lỗi từ máy chủ khác"))
      .toBe("Lỗi từ máy chủ khác");
  });
});
