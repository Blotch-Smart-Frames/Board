/**
 * Security boundaries around people's profiles and preferences. Anyone signed in can read a
 * person's profile by its id, for the names and photos of the people on a board or in an office,
 * but no one can list profiles and collect everyone's address: sharing a board or adding someone to
 * an office finds them through the `findUserByEmail` function instead. Only the person changes
 * their profile, and only they see their preferences, the contacts their overdue tasks escalate
 * to, and where their sync from Google Calendar left off.
 *
 * The address on a profile is what an invitation is sent to, so a profile carrying an address that
 * isn't its owner's would let that owner receive boards and offices meant for someone else.
 *
 * The checks call Firestore directly with each person's ID token, and each refusal is paired with
 * the person themselves making the same call successfully.
 */
import { randomUUID } from "node:crypto";

import { calendarSyncPath, escalationSettingsPath } from "@blotch/model";

import { FIRESTORE_BASE } from "../emulator/constants";
import { firestoreAs, readDocument, seedDocuments } from "../emulator/firestore";
import { type TestUser } from "../emulator/accounts";
import { test as base, expect } from "../fixtures/test-fixtures";

/**
 * A person's profile as the app writes it when they sign in.
 */
const profileOf = (person: TestUser) => ({
  email: person.email,
  displayName: person.name,
  photoURL: null,
  updatedAt: new Date(),
});

const test = base.extend<{ restoreProfiles: void }>({
  // The accounts outlive each test, and later tests find them by the name and address on their
  // profiles, so whatever a test wrote there is put back.
  restoreProfiles: [
    async ({ request, testUser, intruder }, use) => {
      await use();
      await seedDocuments(request, {
        [`users/${testUser.uid}`]: profileOf(testUser),
        [`users/${intruder.uid}`]: profileOf(intruder),
      });
    },
    { auto: true },
  ],
});

test.describe("Security - Profiles", () => {
  test("lets anyone signed in look a person up, and nobody signed out", async ({
    request,
    testUser,
    intruder,
  }) => {
    const profile = `users/${testUser.uid}`;

    const lookedUp = await firestoreAs(request, intruder.idToken).get(profile);
    expect(lookedUp.status()).toBe(200);

    const signedOut = await request.get(`${FIRESTORE_BASE}/${profile}`);
    expect(signedOut.status()).toBe(403);
  });

  test("lets no one list everyone's profile, though each can be read by its id", async ({
    request,
    testUser,
    intruder,
  }) => {
    const listed = await firestoreAs(request, intruder.idToken).list("users");
    expect(listed.status()).toBe(403);
    expect(await listed.text()).not.toContain(testUser.email);
    // Not even someone listed among them.
    expect((await firestoreAs(request, testUser.idToken).list("users")).status()).toBe(403);

    const lookedUp = await firestoreAs(request, intruder.idToken).get(`users/${testUser.uid}`);
    expect(lookedUp.status()).toBe(200);
    expect(await lookedUp.text()).toContain(testUser.email);
  });

  test("lets only the person change their profile", async ({ request, testUser, intruder }) => {
    const profile = `users/${testUser.uid}`;

    const changed = await firestoreAs(request, intruder.idToken).update(profile, {
      displayName: "Impostor",
    });
    expect(changed.status()).toBe(403);
    const replaced = await firestoreAs(request, intruder.idToken).set(profile, {
      email: intruder.email,
      displayName: "Impostor",
    });
    expect(replaced.status()).toBe(403);
    expect(await readDocument(request, profile)).toMatchObject({
      email: testUser.email,
      displayName: testUser.name,
    });

    const own = await firestoreAs(request, testUser.idToken).update(profile, {
      displayName: "Renamed by themselves",
    });
    expect(own.status()).toBe(200);
  });

  test("keeps a person's preferences to themselves", async ({ request, testUser, intruder }) => {
    const preferences = `users/${testUser.uid}/preferences/boardOrder`;
    await seedDocuments(request, { [preferences]: { boardIds: ["first", "second"] } });
    const outsider = firestoreAs(request, intruder.idToken);

    expect((await outsider.get(preferences)).status()).toBe(403);
    expect((await outsider.list(`users/${testUser.uid}/preferences`)).status()).toBe(403);
    expect((await outsider.set(preferences, { boardIds: [] })).status()).toBe(403);

    const owner = firestoreAs(request, testUser.idToken);
    expect((await owner.get(preferences)).status()).toBe(200);
    expect((await owner.set(preferences, { boardIds: ["second", "first"] })).status()).toBe(200);
  });

  test("lets a person give their profile only the address they signed in with", async ({
    request,
    intruder,
  }) => {
    const profile = `users/${intruder.uid}`;
    const session = firestoreAs(request, intruder.idToken);
    // The person may change their own profile, which is what reaches the rule in question.
    expect((await session.update(profile, { displayName: "Ivan Renamed" })).status()).toBe(200);

    const someoneElses = `colleague-${randomUUID()}@example.com`;
    expect((await session.update(profile, { email: someoneElses })).status()).toBe(403);
    expect(await readDocument(request, profile)).toMatchObject({ email: intruder.email });

    // The address they signed in with is theirs to write, as each sign-in does, here over one the
    // profile kept from before their Google address changed.
    await seedDocuments(request, {
      [profile]: { ...profileOf(intruder), email: `old-${intruder.email}` },
    });
    expect((await session.update(profile, { email: intruder.email })).status()).toBe(200);
  });

  test("keeps the contacts a person is escalated to from everyone else", async ({
    request,
    testUser,
    intruder,
    leftovers,
  }) => {
    // Kept apart from the profile, which everyone signed in can read.
    const settings = escalationSettingsPath(testUser.uid);
    const contact = { name: "Their manager", number: "+15550100123", escalation: "level-1" };
    leftovers.push(settings);
    await seedDocuments(request, { [settings]: { contacts: [contact] } });

    const own = await firestoreAs(request, testUser.idToken).get(settings);
    expect(own.status()).toBe(200);
    expect(await own.text()).toContain(contact.number);

    const lookedUp = await firestoreAs(request, intruder.idToken).get(settings);
    expect(lookedUp.status()).toBe(403);
    expect(await lookedUp.text()).not.toContain(contact.number);
  });

  test("keeps where a person's calendar sync left off to themselves, off their profile", async ({
    request,
    testUser,
    intruder,
    leftovers,
  }) => {
    const checkpoint = calendarSyncPath(testUser.uid);
    leftovers.push(checkpoint);
    const own = firestoreAs(request, testUser.idToken);
    const token = `sync-${randomUUID()}`;

    // Not on the profile, which everyone signed in can read.
    const onProfile = await own.update(`users/${testUser.uid}`, { calendarSyncToken: token });
    expect(onProfile.status()).toBe(403);
    expect(
      (await own.set(checkpoint, { calendarSyncToken: token, lastSyncAt: new Date() })).status(),
    ).toBe(200);
    expect((await own.get(checkpoint)).status()).toBe(200);

    const outsider = firestoreAs(request, intruder.idToken);
    const lookedUp = await outsider.get(checkpoint);
    expect(lookedUp.status()).toBe(403);
    expect(await lookedUp.text()).not.toContain(token);
    expect((await outsider.set(checkpoint, { calendarSyncToken: "planted" })).status()).toBe(403);
    expect(await readDocument(request, checkpoint)).toMatchObject({ calendarSyncToken: token });
  });
});
