import { expect, it } from 'vitest';
import { uniqueLabels } from './plan-labels';

it('schlägt nur eindeutige Elementcodes auf der Seite vor', () => {
  const point = { x: 0.1, y: 0.3 };
  expect(uniqueLabels([...['T-12', 't-12 ', '103', 'Raum', ' BS-5 '].map((code) => ({ ...point, code })), { code: 'A3', x: -1, y: 0.2 }])).toEqual([
    { ...point, code: 'BS-5' },
  ]);
});
