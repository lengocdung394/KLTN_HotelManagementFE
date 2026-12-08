import { localizedText } from "../i18n";

const englishRefundErrors: Record<string, string> = {
  "Không tìm thấy yêu cầu hủy booking": "Refund request not found.",
  "Trạng thái yêu cầu không cho phép thao tác này": "This refund request's status does not allow this action.",
  "Cần cung cấp thông tin tài khoản ngân hàng để nhận tiền hoàn": "Bank account details are required to receive the refund.",
  "Số tài khoản ngân hàng không hợp lệ": "The bank account number is invalid.",
  "Cần ghi lý do khi từ chối hoàn tiền": "Enter a reason for rejecting the refund.",
  "Số tiền hoàn vượt quá số tiền khách đã thanh toán": "The refund amount exceeds the amount paid by the guest.",
  "Cần xác nhận số tiền và tài khoản nhận hoàn trước khi duyệt": "Confirm the refund amount and recipient account before approval.",
  "Trạng thái yêu cầu hoàn dư check-out không cho phép thao tác này": "This checkout surplus refund's status does not allow this action.",
  "Cần xác nhận đã giao tiền mặt hoàn cho khách": "Confirm that the cash refund was handed to the guest.",
  "Số tiền hoàn đã thay đổi kể từ lúc xem trước; booking chưa bị hủy. Vui lòng tải lại thông tin hoàn tiền và xác nhận lại.": "The refund amount changed since the preview. The booking was not cancelled; reload the refund details and confirm again.",
  "Số tiền hoàn không hợp lệ để gửi payout": "The refund amount is invalid for payout.",
  "Chọn cách hoàn khoản thu dư trước khi hoàn tất check-out": "Choose how to refund the surplus before completing checkout.",
  "Khoản thu dư chỉ được hoàn bằng tiền mặt hoặc chuyển khoản ngân hàng": "Surplus payments can only be refunded in cash or by bank transfer.",
};

export const localizeRefundErrorMessage = (message: string) =>
  localizedText(message, englishRefundErrors[message.trim()] ?? message);
