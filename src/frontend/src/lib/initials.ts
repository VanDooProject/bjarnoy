/** The (up to two) initials of a name, upper-cased: the text of an avatar circle. "" for a blank name. */
export function initialsOf(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}
