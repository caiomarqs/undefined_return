import { expect, test } from 'vitest';
import { clockText } from './shell';

test('o relógio mostra h:mm:ss, sem zero na frente da hora', () => {
  expect(clockText(new Date(2026, 0, 1, 0, 0, 0))).toBe('0:00:00');
  expect(clockText(new Date(2026, 0, 1, 9, 5, 7))).toBe('9:05:07');
  expect(clockText(new Date(2026, 0, 1, 18, 42, 23))).toBe('18:42:23');
});
