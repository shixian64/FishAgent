import {expect,it} from 'vitest';
import {compareDescription} from './ListingDescriptionEditor';
it('does not confuse a local save or a third-party edit with an online match',()=>{
  expect(compareDescription('A','B','A')).toBe('unchanged');
  expect(compareDescription('A','B','C')).toBe('conflict');
  expect(compareDescription('A','B','B')).toBe('matches');
  expect(compareDescription('A','x\ny','x\r\ny')).toBe('matches');
  expect(compareDescription('A','B',' B')).toBe('conflict');
});
