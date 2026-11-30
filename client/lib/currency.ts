const getSavedLanguage = () =>
  typeof localStorage === "undefined" ? "vi" : localStorage.getItem("language") ?? "vi";

export function formatVnd(
  amount: number,
  language = getSavedLanguage(),
) {
  if (!Number.isFinite(amount)) return "-";

  const locale = language.startsWith("en") ? "en-US" : "vi-VN";
  const formattedAmount = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 0,
  }).format(amount);

  return `${formattedAmount} ${language.startsWith("en") ? "VND" : "VNĐ"}`;
}
