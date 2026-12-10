import type { RenownResponse } from '../../api/types';

/**
 * The account's renown `elapsedHours` after the server last reported it: the total keeps growing at the reported
 * `perHour` (the same real-time basis the resource stockpiles tick on), and `canFoundAnother` follows the grown total
 * against the reported threshold, exactly as `RenownThresholds.AllowsAnotherSettlement` decides it on the server.
 * Everything else (settlement count, threshold, pending feast renown) only changes with a refetch.
 */
export function projectRenown(base: RenownResponse, elapsedHours: number): RenownResponse {
  if (elapsedHours <= 0 || base.perHour <= 0) return base;
  const total = base.total + base.perHour * elapsedHours;
  return { ...base, total, canFoundAnother: total >= base.requiredForNextSettlement };
}
