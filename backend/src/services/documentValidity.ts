export function isDocumentValidOnDate(
  expirationDate: string | Date | null,
  scheduledDate: string,
): boolean {
  if (expirationDate === null) return false;
  const expirationDateText = expirationDate instanceof Date
    ? Number.isNaN(expirationDate.getTime())
      ? ""
      : expirationDate.toISOString().slice(0, 10)
    : expirationDate.slice(0, 10);
  return expirationDateText >= scheduledDate;
}
