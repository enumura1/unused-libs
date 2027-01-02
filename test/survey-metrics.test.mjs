import {describe, expect, test} from 'vitest';
import {distribution, formatDistribution} from '../survey/metrics.mjs';

describe('survey verdict distributions', () => {
  test('UNUSED and LIKELY are different outcomes, including errors', () => {
    const rows = [
      {unused:['unused']}, {unused:['likely']}, {unused:['review']},
      {unused:['used']}, {unused:['service']}, {unused:['ERR']}, {},
    ];
    const d = distribution(rows, 'unused');
    expect(d).toEqual({unused:1, likely:1, review:1, used:1, service:1, error:2});
    expect(formatDistribution(d)).toBe('unused=1, likely=1, review=1, used=1, service=1, error=2');
  });
  test('empty sample reports zero counts rather than NaN', () => {
    expect(distribution([], 'call')).toEqual({unused:0, likely:0, review:0, used:0, service:0, error:0});
  });
});
