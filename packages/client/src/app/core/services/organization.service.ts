import { Service, inject } from '@angular/core';
import {
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { FIRESTORE_DB } from '../firebase/firebase.config';
import {
  customRoleId,
  type CreateOrganizationInput,
  type OrganizationInvite,
  type OrgRoleId,
  type RoleInput,
  type UpdateOrganizationInput,
} from '../../shared/types/board';

/** Letters and digits for a custom role's id. */
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

function randomId(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join('');
}

/**
 * Firestore writes for organizations: the organization itself, its members,
 * its custom roles and its invitations. What each person may change is
 * enforced by firestore.rules, by the permissions of their role, and no one
 * gives out a role stronger than their own.
 */
@Service()
export class OrganizationService {
  private readonly db = inject(FIRESTORE_DB);

  private orgRef(orgId: string) {
    return doc(this.db, 'organizations', orgId);
  }

  private memberRef(orgId: string, uid: string) {
    return doc(this.db, 'organizations', orgId, 'members', uid);
  }

  private roleRef(orgId: string, roleId: string) {
    return doc(this.db, 'organizations', orgId, 'roles', roleId);
  }

  private inviteRef(orgId: string, email: string) {
    return doc(this.db, 'organizations', orgId, 'invites', email);
  }

  /**
   * Makes an organization owned by `uid`, with them as its owner, and resolves
   * with its id. A person's own organization passes their uid as `orgId`, so
   * making it twice can't make two; any other gets an id Firestore makes up.
   */
  async createOrganization(
    input: CreateOrganizationInput,
    uid: string,
    orgId: string = doc(collection(this.db, 'organizations')).id,
  ): Promise<string> {
    const batch = writeBatch(this.db);
    batch.set(this.orgRef(orgId), {
      name: input.name,
      color: input.color,
      ownerId: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(this.memberRef(orgId, uid), {
      uid,
      role: 'owner',
      addedBy: null,
      joinedAt: serverTimestamp(),
    });
    await batch.commit();
    return orgId;
  }

  async updateOrganization(orgId: string, updates: UpdateOrganizationInput): Promise<void> {
    await updateDoc(this.orgRef(orgId), { ...updates, updatedAt: serverTimestamp() });
  }

  /**
   * Deletes the organization; the cleanupDeletedOrganization function removes
   * its boards, offices and members. A tombstone in the same batch retires
   * the id, so no one makes a new organization there and reaches the old
   * boards before they're gone.
   */
  async deleteOrganization(orgId: string): Promise<void> {
    const batch = writeBatch(this.db);
    batch.delete(this.orgRef(orgId));
    batch.set(doc(this.db, 'deletedOrganizations', orgId), { deletedAt: serverTimestamp() });
    await batch.commit();
  }

  /**
   * The organizations `uid` belongs to, by id. Read once, apart from the live
   * list, to tell whether someone belongs to any yet.
   */
  async membershipIds(uid: string): Promise<string[]> {
    const snapshot = await getDocs(
      query(collectionGroup(this.db, 'members'), where('uid', '==', uid)),
    );
    return snapshot.docs.flatMap((member) =>
      member.ref.parent.parent ? [member.ref.parent.parent.id] : [],
    );
  }

  async addMember(orgId: string, uid: string, role: OrgRoleId, addedBy: string): Promise<void> {
    await setDoc(this.memberRef(orgId, uid), {
      uid,
      role,
      addedBy,
      joinedAt: serverTimestamp(),
    });
  }

  async setRole(orgId: string, uid: string, role: OrgRoleId): Promise<void> {
    await updateDoc(this.memberRef(orgId, uid), { role });
  }

  /** Takes someone out of the organization. Also how a member leaves. */
  async removeMember(orgId: string, uid: string): Promise<void> {
    await deleteDoc(this.memberRef(orgId, uid));
  }

  /** Makes `to` the owner, and the owner `from` an admin, in one batch. */
  async handOver(orgId: string, from: string, to: string): Promise<void> {
    const batch = writeBatch(this.db);
    batch.update(this.orgRef(orgId), { ownerId: to, updatedAt: serverTimestamp() });
    batch.update(this.memberRef(orgId, to), { role: 'owner' });
    batch.update(this.memberRef(orgId, from), { role: 'admin' });
    await batch.commit();
  }

  /** Invites an address no one has signed in with, to join with `role` when they do. */
  async invite(orgId: string, email: string, role: OrgRoleId, invitedBy: string): Promise<void> {
    const address = email.trim().toLowerCase();
    await setDoc(this.inviteRef(orgId, address), {
      email: address,
      role,
      invitedBy,
      createdAt: serverTimestamp(),
    });
  }

  /** Withdraws an invitation, or turns one down. */
  async deleteInvite(orgId: string, email: string): Promise<void> {
    await deleteDoc(this.inviteRef(orgId, email));
  }

  /** Invitations waiting for the address a person signed in with, and where each is from. */
  async invitesFor(email: string): Promise<{ orgId: string; invite: OrganizationInvite }[]> {
    const snapshot = await getDocs(
      query(collectionGroup(this.db, 'invites'), where('email', '==', email.toLowerCase())),
    );
    return snapshot.docs.flatMap((invite) => {
      const org = invite.ref.parent.parent;
      return org
        ? [{ orgId: org.id, invite: { id: invite.id, ...invite.data() } as OrganizationInvite }]
        : [];
    });
  }

  /** Joins with the role an invitation offers, taking the invitation in the same batch. */
  async acceptInvite(orgId: string, invite: OrganizationInvite, uid: string): Promise<void> {
    const batch = writeBatch(this.db);
    batch.set(this.memberRef(orgId, uid), {
      uid,
      role: invite.role,
      addedBy: invite.invitedBy,
      joinedAt: serverTimestamp(),
    });
    batch.delete(this.inviteRef(orgId, invite.id));
    await batch.commit();
  }

  /** Makes a custom role and resolves with its id. */
  async createRole(orgId: string, input: RoleInput): Promise<string> {
    const roleId = customRoleId(randomId(10));
    await setDoc(this.roleRef(orgId, roleId), {
      name: input.name,
      permissions: input.permissions,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return roleId;
  }

  async updateRole(orgId: string, roleId: string, input: RoleInput): Promise<void> {
    await updateDoc(this.roleRef(orgId, roleId), {
      name: input.name,
      permissions: input.permissions,
      updatedAt: serverTimestamp(),
    });
  }

  /** Deletes a custom role, making everyone who held it (`holderIds`) a Member in the same batch. */
  async deleteRole(orgId: string, roleId: string, holderIds: string[]): Promise<void> {
    const batch = writeBatch(this.db);
    for (const uid of holderIds) batch.update(this.memberRef(orgId, uid), { role: 'member' });
    batch.delete(this.roleRef(orgId, roleId));
    await batch.commit();
  }
}
