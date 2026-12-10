// SVG path data (24×24 viewBox, drawn as strokes) shared by every place that shows the same icon, so the HUD column and the
// reports list cannot drift apart.

/** Two crossed swords: armies in the HUD column, battles (sieges included) in the reports list. */
export const CROSSED_SWORDS_PATHS = [
  'M5 5 17.5 17.5M5 5V8.5M5 5H8.5',
  'M19 5 6.5 17.5M19 5V8.5M19 5H15.5',
  'M15.5 15.5 18.5 18.5M8.5 15.5 5.5 18.5',
] as const;

/** Two swords over a wave: a fight at sea. */
export const FIELD_BATTLE_PATHS = [
  'M6 4 15.5 13.5M6 4V7M6 4H9',
  'M18 4 8.5 13.5M18 4V7M18 4H15',
  'M3 19.5c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0',
] as const;

/** A paw: a wildlife camp. The four toes are the circles in `CAMP_TOES`. */
export const CAMP_PAW_PATH =
  'M12 12.5c-2.6 0-5 2.6-5 5 0 1.6 1.3 2.5 2.7 2.5 1 0 1.5-.5 2.3-.5s1.3.5 2.3.5c1.4 0 2.7-.9 2.7-2.5 0-2.4-2.4-5-5-5Z';
export const CAMP_TOES = [
  { cx: 6, cy: 10 },
  { cx: 9.5, cy: 6.2 },
  { cx: 14.5, cy: 6.2 },
  { cx: 18, cy: 10 },
] as const;
export const CAMP_TOE_RADIUS = 1.7;

/** A banner on a pole: an army. */
export const ARMY_PATHS = ['M6 21V3.5', 'M6 4.5h11.5L15 8l2.5 3.5H6'] as const;

/** A pair of scales: a trade. */
export const TRADE_PATHS = ['M12 4v15.5M8 20h8M5 7h14', 'M5 7 2.5 12.5a2.6 2.6 0 0 0 5 0Z', 'M19 7l-2.5 5.5a2.6 2.6 0 0 0 5 0Z'] as const;

/** An envelope: the Reports panel itself. */
export const LETTER_PATHS = ['M4 6.5h16v11.5H4Z', 'M4 7l8 6 8-6'] as const;

/** A map pin (drawn at stroke width 2.2): a report's location link. */
export const PIN_PATH = 'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z';
export const PIN_DOT = { cx: 12, cy: 10, r: 2.3 } as const;

/** A speech bubble: Messages (panel column icon and phone chip). */
export const SPEECH_BUBBLE_PATH = 'M4 5h16v11H9l-5 4Z';

/** Diagonal arrows pointing out: opens a docked panel's whole list in its window. */
export const EXPAND_PATH = 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7';

/**
 * The 16px row icons of the account menu and the phone drawer (24x24 viewBox, drawn as strokes, `currentColor`). One list, so
 * the desktop menu and the drawer show the same glyph for the same row.
 */
export const MENU_ICON_PATHS = {
  trophy: [
    'M6 9H4.5a2.5 2.5 0 0 1 0-5H6',
    'M18 9h1.5a2.5 2.5 0 0 0 0-5H18',
    'M4 22h16',
    'M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22',
    'M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22',
    'M18 2H6v7a6 6 0 0 0 12 0V2Z',
  ],
  guild: [
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2',
    'M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
    'M22 21v-2a4 4 0 0 0-3-3.87',
    'M16 3.13a4 4 0 0 1 0 7.75',
  ],
  docs: ['M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z', 'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z'],
  language: ['m5 8 6 6', 'm4 14 6-6 2-3', 'M2 5h12', 'M7 2h1', 'm22 22-5-10-5 10', 'M14 18h6'],
  profile: ['M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2', 'M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z'],
  /** A toothed gear outline with its hub. */
  settings: [
    'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
    'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  ],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'm16 17 5-5-5-5', 'M21 12H9'],
  switchWorld: ['m16 3 4 4-4 4', 'M20 7H4', 'm8 21-4-4 4-4', 'M4 17h16'],
  chevronRight: ['m9 18 6-6-6-6'],
  chevronLeft: ['m15 18-6-6 6-6'],
} as const;

export type MenuIconName = keyof typeof MENU_ICON_PATHS;
