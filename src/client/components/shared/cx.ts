/** Joins class names, skipping falsy values. Tailwind classes must stay static strings. */
export function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}
