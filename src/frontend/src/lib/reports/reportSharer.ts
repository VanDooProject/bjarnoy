import { inject, type InjectionKey } from 'vue';

/**
 * The name of the player who shared the report being read, when the reader is someone else: the cards then say "Ketil's units"
 * where they would say "Your units" to the sharer. null (the default) is the report of the reader's own.
 */
export const REPORT_SHARER: InjectionKey<string | null> = Symbol('reportSharer');

export function useReportSharer(): string | null {
  return inject(REPORT_SHARER, null);
}
