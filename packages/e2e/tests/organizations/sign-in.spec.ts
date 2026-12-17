/**
 * What happens to someone's organizations as they sign in: a first organization of their own, or
 * the ones they were invited to by the address they sign in with.
 */
import { randomUUID } from "node:crypto";

import { signInWithIdp } from "../emulator/auth";
import { readDocument, seedDocuments } from "../emulator/firestore";
import { seedOrganization } from "../emulator/seed-organization";
import { expect, test } from "../fixtures/test-fixtures";
import { mainNav, signInWithGoogle } from "../fixtures/util";

/** A Google account Board has never seen. */
function newcomer() {
  const id = randomUUID();
  return { sub: `e2e-${id}`, email: `newcomer-${id}@example.com`, name: "Nia Newcomer" };
}

test.describe("Organizations at sign-in", () => {
  test("gives someone who belongs to none an organization of their own", async ({
    page,
    request,
    leftovers,
  }) => {
    const profile = newcomer();
    const { uid } = await signInWithIdp(request, profile);
    leftovers.push(`organizations/${uid}`, `users/${uid}`);

    await page.goto("/");
    await signInWithGoogle(page, { email: profile.email });
    await expect(mainNav(page)).toBeVisible();

    await expect
      .poll(() => readDocument(request, `organizations/${uid}`))
      .toMatchObject({ name: "Nia's organization", ownerId: uid, color: "#6366f1" });
    expect(await readDocument(request, `organizations/${uid}/members/${uid}`)).toMatchObject({
      uid,
      role: "owner",
      addedBy: null,
    });
  });

  test("joins the organizations someone was invited to, and makes them none of their own", async ({
    page,
    request,
    teammate,
    leftovers,
  }) => {
    const profile = newcomer();
    const { uid } = await signInWithIdp(request, profile);
    leftovers.push(`users/${uid}`);
    const orgId = await seedOrganization(request, teammate.uid, { name: "Acme" });
    await seedDocuments(request, {
      [`organizations/${orgId}/invites/${profile.email}`]: {
        email: profile.email,
        role: "roomManager",
        invitedBy: teammate.uid,
        createdAt: new Date(),
      },
    });

    await page.goto("/");
    await signInWithGoogle(page, { email: profile.email });
    await expect(mainNav(page)).toBeVisible();

    await expect
      .poll(() => readDocument(request, `organizations/${orgId}/members/${uid}`))
      .toMatchObject({ uid, role: "roomManager", addedBy: teammate.uid });
    expect(
      await readDocument(request, `organizations/${orgId}/invites/${profile.email}`),
    ).toBeUndefined();
    expect(await readDocument(request, `organizations/${uid}`)).toBeUndefined();
  });
});
