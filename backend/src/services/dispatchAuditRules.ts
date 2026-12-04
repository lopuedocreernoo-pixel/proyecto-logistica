export function canCompleteSecondDispatchControl(
  firstControlUserId: string | null,
  secondControlUserId: string,
): boolean {
  return firstControlUserId !== null && firstControlUserId !== secondControlUserId;
}
