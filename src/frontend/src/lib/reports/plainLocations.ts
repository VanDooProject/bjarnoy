import type { InjectionKey } from 'vue';

/** Provided as true around report cards whose coordinates are not on the viewer's map (ReportLocationLink.vue then draws plain text). */
export const PLAIN_REPORT_LOCATIONS: InjectionKey<boolean> = Symbol('plainReportLocations');
