/**
 * @oxog/health - Object Utilities
 *
 * Helpers for records keyed by user-supplied names (check names), where keys
 * such as `__proto__` or `constructor` must behave like any other key.
 * @packageDocumentation
 */

/**
 * Set an own enumerable property. Plain assignment of `__proto__` would
 * replace the prototype instead of adding a key.
 */
export function setOwn<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Read an own property only; inherited members such as `constructor` are
 * reported as missing.
 */
export function getOwn<T>(target: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(target, key) ? target[key] : undefined;
}
