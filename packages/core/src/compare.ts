/** Orders strings by UTF-16 code unit, independent of the locale. Pass it to every `.sort()`. */
export function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}
