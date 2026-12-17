import { expect, test } from 'vitest';
import { accountScope, loginTarget } from './session';

test('Login only returns to the application', () => {
  for (const path of [null, '', 'https://example.org', '//example.org', '/\\example.org', '/\n/example.org']) expect(loginTarget(path)).toBe('/');
  for (const path of ['/berichte?objekt=123', '/oauth/authorize?redirect_uri=https%3A%2F%2Fexample.org']) expect(loginTarget(path)).toBe(path);
});
test('Offline data belongs to one user and workspace', () => {
  expect(new Set([accountScope('a','1'),accountScope('a','2'),accountScope('b','1')]).size).toBe(3);
});
