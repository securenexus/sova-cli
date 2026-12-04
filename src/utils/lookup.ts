/**
 * An empty string-keyed table with no prototype.
 *
 * Manifest and lockfile names are untrusted input. In a plain `{}`, a lookup
 * for a package called `constructor`, `toString` or `__proto__` returns an
 * inherited Object.prototype member instead of `undefined`, and assigning to
 * `__proto__` replaces the prototype instead of storing a value. A
 * null-prototype object only ever holds its own keys.
 */
export function lookupTable<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}
