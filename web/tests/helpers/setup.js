// Minimal DOM matchers (instead of adding @testing-library/jest-dom).
import { expect } from 'vitest';

const text = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ');
expect.extend({
  toHaveTextContent(el, expected) {
    const t = text(el);
    const pass = expected instanceof RegExp ? expected.test(t) : t.includes(expected);
    return { pass, message: () => `expected element ${pass ? 'not ' : ''}to contain "${expected}", got "${t.slice(0, 300)}"` };
  },
  toBeDisabled(el) {
    const pass = !!el?.disabled;
    return { pass, message: () => `expected element ${pass ? 'not ' : ''}to be disabled` };
  },
  toHaveValue(el, expected) {
    const pass = el?.value === expected;
    return { pass, message: () => `expected value "${expected}", got "${el?.value}"` };
  },
  toHaveAttribute(el, name, value) {
    const has = el?.hasAttribute?.(name);
    const pass = has && (value === undefined || el.getAttribute(name) === value);
    return { pass, message: () => `expected attribute ${name}=${value}, got ${el?.getAttribute?.(name)}` };
  },
});
