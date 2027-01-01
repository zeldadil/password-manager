/**
 * The vault row monogram (FE redesign 4/4, t_f64ea39f): the first letter or
 * digit of the resource name, upper-cased; `?` when the name has none.
 * Decorative only — drawn by CSS from a data attribute, hidden from assistive
 * tech.
 */
export function monogram(name: string): string {
  const first = /[\p{L}\p{N}]/u.exec(name)?.[0]
  return first ? first.toLocaleUpperCase() : '?'
}
