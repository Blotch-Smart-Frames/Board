/**
 * Security boundaries around offices and their meeting rooms: someone outside an office's
 * organization can never read or change anything in it, everyone in it can do what their role
 * there lets them and no more, and nobody writes a booking except through the functions, which
 * check it for clashes.
 *
 * The checks call Firestore directly with each person's ID token, since the app only ever asks for
 * what its user may have. Each refusal is paired with someone allowed making the same call
 * successfully, so a check cannot pass just because the request was malformed.
 */
import { randomUUID } from "node:crypto";

import { firestoreAs, readDocument } from "../emulator/firestore";
import { expect } from "../fixtures/test-fixtures";
import { BOOKING_TITLE, HOUR, newRoom, OFFICE_NAME, ROOM_NAME, test } from "./office-scene";

test.describe("Security - Office access", () => {
  test("lets everyone in the organization read the office, its rooms and its bookings", async ({
    request,
    scene,
  }) => {
    for (const person of [scene.owner, scene.admin, scene.roomManager, scene.member]) {
      const session = firestoreAs(request, person.idToken);
      for (const path of [scene.office, scene.room, scene.booking]) {
        expect((await session.get(path)).status(), `${person.name}: ${path}`).toBe(200);
      }
      for (const path of [`${scene.office}/rooms`, `${scene.office}/bookings`]) {
        expect((await session.list(path)).status(), `${person.name}: ${path}`).toBe(200);
      }
    }
  });

  test("refuses someone outside the organization everything in the office", async ({
    request,
    scene,
  }) => {
    const outsider = firestoreAs(request, scene.outsider.idToken);

    for (const path of [scene.office, scene.room, scene.booking]) {
      expect((await outsider.get(path)).status(), path).toBe(403);
    }
    for (const path of [`${scene.office}/rooms`, `${scene.office}/bookings`, "offices"]) {
      expect((await outsider.list(path)).status(), path).toBe(403);
    }
  });

  test("refuses someone outside the organization any change to the office, taking it included", async ({
    request,
    scene,
  }) => {
    const outsider = firestoreAs(request, scene.outsider.idToken);

    expect(
      (
        await outsider.update(scene.office, { orgId: scene.outsider.uid, updatedAt: new Date() })
      ).status(),
    ).toBe(403);
    expect((await outsider.update(scene.office, { name: "Taken over" })).status()).toBe(403);
    expect((await outsider.update(scene.room, { capacity: 99 })).status()).toBe(403);
    expect(
      (await outsider.set(`${scene.office}/rooms/planted`, newRoom("Planted room"))).status(),
    ).toBe(403);
    expect((await outsider.delete(scene.room)).status()).toBe(403);

    expect(await readDocument(request, scene.office)).toMatchObject({
      name: OFFICE_NAME,
      orgId: scene.owner.uid,
    });
    expect(await readDocument(request, scene.room)).toMatchObject({ name: ROOM_NAME, capacity: 6 });
    expect(await readDocument(request, `${scene.office}/rooms/planted`)).toBeUndefined();
  });

  test("lets nobody write a booking directly, not even the organization's owner", async ({
    request,
    scene,
  }) => {
    for (const person of [scene.owner, scene.member, scene.outsider]) {
      const session = firestoreAs(request, person.idToken);
      const rewritten = await session.update(scene.booking, { title: "Rewritten" });
      expect(rewritten.status(), person.name).toBe(403);
      expect((await session.delete(scene.booking)).status(), person.name).toBe(403);
      const forged = await session.set(`${scene.office}/bookings/forged-${randomUUID()}`, {
        roomId: scene.roomId,
        title: "Forged",
        status: "confirmed",
        start: new Date(Date.now() + 3 * HOUR),
        end: new Date(Date.now() + 4 * HOUR),
        createdBy: person.uid,
      });
      expect(forged.status(), person.name).toBe(403);
    }

    expect(await readDocument(request, scene.booking)).toMatchObject({
      title: BOOKING_TITLE,
      status: "confirmed",
    });
  });

  test("shows someone outside the organization nothing of the office in the app", async ({
    pageAs,
    scene,
  }) => {
    const page = await pageAs(scene.outsider);

    await page.goto(`/rooms/${scene.officeId}`);
    await expect(
      page
        .getByText("Office not found")
        .or(page.getByRole("alert").filter({ hasText: "Couldn't load" })),
    ).toBeVisible();
    await expect(page.getByText(OFFICE_NAME)).toHaveCount(0);
    await expect(page.getByText(ROOM_NAME)).toHaveCount(0);

    await page.goto(`/rooms/${scene.officeId}/${scene.roomId}`);
    await expect(
      page
        .getByText(/^(Office|Room) not found$/)
        .or(page.getByRole("alert").filter({ hasText: "Couldn't load" }))
        .first(),
    ).toBeVisible();
    await expect(page.getByText(OFFICE_NAME)).toHaveCount(0);
    await expect(page.getByText(ROOM_NAME)).toHaveCount(0);
    await expect(page.getByText(BOOKING_TITLE)).toHaveCount(0);
  });
});

test.describe("Security - Office roles", () => {
  test("lets only roles that manage offices run one, and nobody move it to another organization", async ({
    request,
    scene,
  }) => {
    for (const person of [scene.member, scene.roomManager]) {
      const session = firestoreAs(request, person.idToken);
      expect(
        (await session.update(scene.office, { name: "Renamed", updatedAt: new Date() })).status(),
        person.name,
      ).toBe(403);
      expect(
        (
          await session.update(scene.office, { timeZone: "Asia/Tokyo", updatedAt: new Date() })
        ).status(),
        person.name,
      ).toBe(403);
    }
    expect(await readDocument(request, scene.office)).toMatchObject({ name: OFFICE_NAME });

    const admin = firestoreAs(request, scene.admin.idToken);
    expect(
      (
        await admin.update(scene.office, { orgId: scene.admin.uid, updatedAt: new Date() })
      ).status(),
    ).toBe(403);
    expect(
      (
        await admin.update(scene.office, { name: "Renamed by the admin", updatedAt: new Date() })
      ).status(),
    ).toBe(200);
  });

  test("lets room managers and admins set up rooms, and no plain member", async ({
    request,
    scene,
  }) => {
    const member = firestoreAs(request, scene.member.idToken);
    expect((await member.update(scene.room, { capacity: 12 })).status()).toBe(403);
    expect(
      (await member.set(`${scene.office}/rooms/by-a-member`, newRoom("Member's room"))).status(),
    ).toBe(403);
    expect((await member.delete(scene.room)).status()).toBe(403);

    const roomManager = firestoreAs(request, scene.roomManager.idToken);
    expect(
      (await roomManager.update(scene.room, { capacity: 12, updatedAt: new Date() })).status(),
    ).toBe(200);
    expect(
      (
        await firestoreAs(request, scene.admin.idToken).set(
          `${scene.office}/rooms/by-the-admin`,
          newRoom("Admin's room"),
        )
      ).status(),
    ).toBe(200);
  });

  test("takes the office from someone who leaves the organization", async ({ request, scene }) => {
    const member = firestoreAs(request, scene.member.idToken);
    expect((await member.get(scene.office)).status()).toBe(200);

    expect(
      (
        await member.delete(`organizations/${scene.owner.uid}/members/${scene.member.uid}`)
      ).status(),
    ).toBe(200);
    for (const path of [scene.office, scene.room, scene.booking]) {
      expect((await member.get(path)).status(), path).toBe(403);
    }
  });

  test("lets only a role that manages offices make one in its organization", async ({
    request,
    scene,
    leftovers,
  }) => {
    const office = (orgId: string) => ({
      name: "A new office",
      orgId,
      timeZone: "UTC",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const planted = `offices/e2e-planted-${randomUUID()}`;
    leftovers.push(planted);
    for (const person of [scene.outsider, scene.member, scene.roomManager]) {
      const session = firestoreAs(request, person.idToken);
      expect((await session.set(planted, office(scene.owner.uid))).status(), person.name).toBe(403);
    }
    expect(await readDocument(request, planted)).toBeUndefined();

    // The outsider owns an organization of their own, where they may.
    const own = `offices/e2e-own-${randomUUID()}`;
    leftovers.push(own);
    expect(
      (
        await firestoreAs(request, scene.outsider.idToken).set(own, office(scene.outsider.uid))
      ).status(),
    ).toBe(200);
    const made = `offices/e2e-made-${randomUUID()}`;
    leftovers.push(made);
    expect(
      (await firestoreAs(request, scene.admin.idToken).set(made, office(scene.owner.uid))).status(),
    ).toBe(200);
  });
});
