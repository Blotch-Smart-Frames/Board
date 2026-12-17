import {
  attendeeChoices,
  attendeeInputs,
  EMAIL_PATTERN,
  samePeople,
  samePerson,
} from './attendees';

const bob = { uid: 'u-bob', name: 'Bob', email: 'bob@example.com' };
const guest = { uid: null, name: 'guest@example.com', email: 'guest@example.com' };

describe('samePerson', () => {
  it('matches members by id, whatever their address', () => {
    expect(samePerson(bob, { ...bob, name: 'Robert', email: null })).toBe(true);
    expect(samePerson(bob, { ...bob, uid: 'u-other' })).toBe(false);
  });

  it('matches guests by address, in any case', () => {
    expect(samePerson(guest, { ...guest, email: 'Guest@Example.COM' })).toBe(true);
    expect(samePerson(guest, { ...guest, email: 'other@example.com' })).toBe(false);
    expect(samePerson({ ...guest, email: null }, { ...guest, email: null })).toBe(false);
  });

  it("doesn't take a guest for the member with their address", () => {
    expect(samePerson(bob, { ...guest, name: bob.email, email: bob.email })).toBe(false);
  });
});

describe('samePeople', () => {
  it('needs the same people in the same order', () => {
    expect(samePeople([bob, guest], [{ ...bob }, { ...guest }])).toBe(true);
    expect(samePeople([bob, guest], [guest, bob])).toBe(false);
    expect(samePeople([bob], [bob, guest])).toBe(false);
    expect(samePeople([], [])).toBe(true);
  });
});

describe('attendeeInputs', () => {
  it('sends members by id and guests by address', () => {
    expect(attendeeInputs([bob, guest])).toEqual([
      { uid: 'u-bob' },
      { email: 'guest@example.com' },
    ]);
    // A guest is named by their address.
    expect(attendeeInputs([{ ...guest, email: null }])).toEqual([{ email: 'guest@example.com' }]);
  });
});

describe('attendeeChoices', () => {
  it("holds a booking's people as the picker does", () => {
    expect(
      attendeeChoices([
        { uid: 'u-bob', name: 'Bob', email: 'bob@example.com' },
        { uid: null, name: 'guest@example.com', email: 'guest@example.com' },
      ]),
    ).toEqual([bob, guest]);
    expect(attendeeChoices()).toEqual([]);
  });
});

describe('EMAIL_PATTERN', () => {
  it('takes something that looks like an address', () => {
    expect(EMAIL_PATTERN.test('ada@example.co.uk')).toBe(true);
    expect(EMAIL_PATTERN.test('ada@example')).toBe(false);
    expect(EMAIL_PATTERN.test('ada example@example.com')).toBe(false);
    expect(EMAIL_PATTERN.test('Ada')).toBe(false);
  });
});
