import type { AttendeeInput, BookingAttendee } from '../../../shared/types/board';

/**
 * Someone picked for a meeting: someone in the office's organization, or a
 * guest from outside it known by email alone (no `uid`, and named by the
 * address).
 */
export type AttendeeChoice = {
  uid: string | null;
  name: string;
  email: string | null;
  photoURL?: string | null;
};

/** Something, an @, something, a dot, something; the server checks it again. */
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Whether two picks are the same person: by id for people in the organization, by address for guests. */
export function samePerson(a: AttendeeChoice, b: AttendeeChoice): boolean {
  if (a.uid || b.uid) return a.uid === b.uid;
  return !!a.email && a.email.toLowerCase() === b.email?.toLowerCase();
}

/** Whether two lists have the same people in the same order. */
export function samePeople(a: readonly AttendeeChoice[], b: readonly AttendeeChoice[]): boolean {
  return a.length === b.length && a.every((person, i) => samePerson(person, b[i]!));
}

/** What the server is sent for each pick. */
export function attendeeInputs(choices: readonly AttendeeChoice[]): AttendeeInput[] {
  return choices.map((choice) =>
    choice.uid ? { uid: choice.uid } : { email: choice.email ?? choice.name },
  );
}

/** The people a booking lists, as the picker holds them. */
export function attendeeChoices(attendees: readonly BookingAttendee[] = []): AttendeeChoice[] {
  return attendees.map(({ uid, name, email }) => ({ uid, name, email }));
}
