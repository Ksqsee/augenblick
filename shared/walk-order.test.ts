import { expect, it } from 'vitest';
import { walkSort } from './walk-order';

const pin = (code: string, markerX: number | null, floorPlanId = 'a', floor = 'EG') =>
  ({ code, markerX, markerY: 0, floorPlanId, floor });

it('verkürzt Umwege auf demselben Plan ab der ersten Station', () => {
  const items = [pin('A',0), pin('B',1), pin('C',0.1)];
  expect(walkSort(items).map(i => i.code)).toEqual(['A','C','B']);
  expect(items[1].code).toBe('B');
});
it('bewahrt Planwechsel, Etagen und Stationen ohne gültige Markierung', () => {
  for (const stop of [pin('C',null),pin('C',-1),pin('C',0.1,'b'),pin('C',0.1,'a','OG')]) {
    const items = [pin('A',0),pin('B',1),stop];
    expect(walkSort(items)).toEqual(items);
  }
});
