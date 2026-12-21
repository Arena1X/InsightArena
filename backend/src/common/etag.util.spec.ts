import { matchesIfNoneMatch } from './etag.util';

describe('matchesIfNoneMatch', () => {
  it.each([
    ['an exact match', '"abc"', true],
    ['a weak validator', 'W/"abc"', true],
    ['a list containing the tag', '"x", "abc"', true],
    ['the wildcard', '*', true],
    ['a different tag', '"x"', false],
    ['a missing header', undefined, false],
  ])('handles %s', (_name, header, expected) => {
    expect(matchesIfNoneMatch(header, '"abc"')).toBe(expected);
  });
});
