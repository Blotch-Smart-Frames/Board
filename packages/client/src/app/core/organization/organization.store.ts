import { DOCUMENT } from '@angular/common';
import { Service, computed, effect, inject, resource, signal, untracked } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { Observable, combineLatest, distinctUntilChanged, map, of, switchMap } from 'rxjs';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  collectionGroup,
  doc,
  onSnapshot,
  query,
  where,
  type Query,
} from 'firebase/firestore';
import { FIRESTORE_DB } from '../firebase/firebase.config';
import { AuthStore } from '../auth/auth.store';
import { collectionSignal } from '../interop/signal-interop';
import { OrganizationService } from '../services/organization.service';
import { UserService } from '../services/user.service';
import {
  BUILT_IN_ROLES,
  DEFAULT_ORG_COLOR,
  personalOrganizationName,
  roleName,
  rolePermissions,
  type Organization,
  type OrganizationInvite,
  type OrganizationMember,
  type OrganizationRole,
  type OrgPermission,
  type OrgRoleId,
} from '../../shared/types/board';

/** A person's place in one organization. */
export type Membership = { orgId: string; role: OrgRoleId };

/** A member of the current organization, with what their profile says about them. */
export type OrgPerson = {
  id: string;
  name: string;
  email: string;
  photoURL: string | null;
  role: OrgRoleId;
  roleName: string;
};

/** Where the organization someone last worked in is kept, per person, on this device. */
export const CURRENT_ORG_KEY = 'board.organization';

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** Built-in roles first, strongest first, then custom roles. */
function roleRank(role: OrgRoleId): number {
  const index = (BUILT_IN_ROLES as readonly string[]).indexOf(role);
  return index === -1 ? BUILT_IN_ROLES.length : index;
}

/**
 * The organizations the signed-in person belongs to, the one they're working
 * in, and what they may do there. App-wide: every page shows the current
 * organization's boards and rooms.
 *
 * At sign-in it takes up any invitations to the person's address and, if they
 * belong to no organization yet, makes them one of their own.
 */
@Service()
export class OrganizationStore {
  private readonly db = inject(FIRESTORE_DB);
  private readonly authStore = inject(AuthStore);
  private readonly organizationService = inject(OrganizationService);
  private readonly userService = inject(UserService);
  // Board runs only in the browser, where there's always a window.
  private readonly storage = inject(DOCUMENT).defaultView!.localStorage;

  readonly userId = computed(() => this.authStore.user()?.uid ?? null);

  /** Whose organizations were last set up, so sign-in's setup runs once per person. */
  private setUpFor: string | null = null;

  private readonly membershipsQuery = computed<Query | null>(() => {
    const uid = this.userId();
    return uid ? query(collectionGroup(this.db, 'members'), where('uid', '==', uid)) : null;
  });

  /** The person's memberships: `undefined` while loading. */
  readonly memberships = collectionSignal<Membership>(
    () => this.membershipsQuery(),
    (snapshot) => ({
      orgId: snapshot.ref.parent.parent!.id,
      role: (snapshot.data() as OrganizationMember).role,
    }),
  );

  private readonly orgIds = computed(
    () => [...new Set((this.memberships() ?? []).map((membership) => membership.orgId))].sort(),
    { equal: sameIds },
  );

  /** Each organization's document, live, with the ids they were read for. */
  private readonly organizationDocs = toSignal(
    toObservable(this.orgIds).pipe(
      distinctUntilChanged(sameIds),
      switchMap((ids) =>
        ids.length === 0
          ? of({ ids, docs: [] })
          : combineLatest(ids.map((id) => this.organizationDoc(id))).pipe(
              map((docs) => ({ ids, docs })),
            ),
      ),
    ),
  );

  /** Every organization the person belongs to, by name: `undefined` while loading. */
  readonly organizations = computed<Organization[] | undefined>(() => {
    if (this.memberships() === undefined) return undefined;
    const read = this.organizationDocs();
    if (!read || !sameIds(read.ids, this.orgIds())) return undefined;
    return read.docs
      .filter((org): org is Organization => org !== null)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  });

  /** The organization the person picked, as kept on this device; null for none yet. */
  private readonly chosenOrgId = signal<string | null>(null);

  /**
   * The organization being worked in: the one picked last, if the person
   * still belongs to it, else their own, else the first by name. Null while
   * loading, and for someone in none.
   */
  readonly currentOrgId = computed<string | null>(() => {
    const orgs = this.organizations();
    if (!orgs?.length) return null;
    const chosen = this.chosenOrgId();
    if (chosen && orgs.some((org) => org.id === chosen)) return chosen;
    return orgs.find((org) => org.id === this.userId())?.id ?? orgs[0]!.id;
  });

  readonly currentOrg = computed<Organization | null>(
    () => this.organizations()?.find((org) => org.id === this.currentOrgId()) ?? null,
  );

  /** Whether the person's organizations have loaded and one is picked. */
  readonly isReady = computed(() => this.currentOrg() !== null);

  /** Whether they belong to more than one organization, so there's one to switch to. */
  readonly canSwitch = computed(() => (this.organizations()?.length ?? 0) > 1);

  /** The person's role in the current organization. */
  readonly role = computed<OrgRoleId | null>(
    () =>
      this.memberships()?.find((membership) => membership.orgId === this.currentOrgId())?.role ??
      null,
  );

  readonly isOwner = computed(() => {
    const org = this.currentOrg();
    return !!org && org.ownerId === this.userId();
  });

  private readonly rolesQuery = computed<Query | null>(() => {
    const orgId = this.currentOrgId();
    return orgId ? query(collection(this.db, 'organizations', orgId, 'roles')) : null;
  });

  private readonly roleDocs = collectionSignal<OrganizationRole>(() => this.rolesQuery());

  /** The current organization's custom roles, by name. */
  readonly customRoles = computed<OrganizationRole[]>(() =>
    [...(this.roleDocs() ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
  );

  /** What the person may do in the current organization. */
  readonly permissions = computed<ReadonlySet<OrgPermission>>(() =>
    rolePermissions(this.role(), this.customRoles()),
  );

  private readonly membersQuery = computed<Query | null>(() => {
    const orgId = this.currentOrgId();
    return orgId ? query(collection(this.db, 'organizations', orgId, 'members')) : null;
  });

  private readonly memberDocs = collectionSignal<OrganizationMember>(() => this.membersQuery());

  private readonly profiles = resource({
    params: () => {
      const ids = (this.memberDocs() ?? []).map((member) => member.id).sort();
      return ids.length ? { ids } : undefined;
    },
    loader: ({ params }) => this.userService.getUsersByIds(params.ids),
  });

  /** Whether the current organization's members have loaded. */
  readonly membersLoaded = computed(() => this.memberDocs() !== undefined);

  /**
   * Everyone in the current organization: by role, strongest first, then by
   * name. Until their profiles load, or if they can't be read, people show as
   * "Unknown user".
   */
  readonly members = computed<OrgPerson[]>(() => {
    const users = this.profiles.hasValue() ? this.profiles.value() : [];
    const roles = this.customRoles();
    return (this.memberDocs() ?? [])
      .map((member): OrgPerson => {
        const user = users.find((candidate) => candidate.id === member.id);
        return {
          id: member.id,
          name: user?.displayName || user?.email || 'Unknown user',
          email: user?.email ?? '',
          photoURL: user?.photoURL ?? null,
          role: member.role,
          roleName: roleName(member.role, roles),
        };
      })
      .sort((a, b) => roleRank(a.role) - roleRank(b.role) || a.name.localeCompare(b.name));
  });

  private readonly invitesQuery = computed<Query | null>(() => {
    const orgId = this.currentOrgId();
    return orgId ? query(collection(this.db, 'organizations', orgId, 'invites')) : null;
  });

  private readonly inviteDocs = collectionSignal<OrganizationInvite>(() => this.invitesQuery());

  /**
   * Addresses invited to the current organization that haven't signed in yet,
   * by address; undefined while they load.
   */
  readonly invites = computed<OrganizationInvite[] | undefined>(() =>
    this.inviteDocs()
      ?.slice()
      .sort((a, b) => a.email.localeCompare(b.email)),
  );

  /** The ids of everyone in the current organization. */
  readonly memberIds = computed<ReadonlySet<string>>(
    () => new Set((this.memberDocs() ?? []).map((member) => member.id)),
  );

  constructor() {
    // Each person's last organization, kept on this device.
    effect(() => {
      const uid = this.userId();
      this.chosenOrgId.set(
        uid ? (this.storage.getItem(`${CURRENT_ORG_KEY}.${uid}`) ?? null) : null,
      );
    });

    effect(() => {
      const user = this.authStore.user();
      if (!user) {
        this.setUpFor = null;
        return;
      }
      if (this.setUpFor === user.uid) return;
      this.setUpFor = user.uid;
      untracked(() => void this.setUp(user));
    });
  }

  /** One organization's document, live; null once it's gone or the person can no longer read it. */
  private organizationDoc(id: string): Observable<Organization | null> {
    return new Observable<Organization | null>((subscriber) =>
      onSnapshot(
        doc(this.db, 'organizations', id),
        (snapshot) =>
          subscriber.next(
            snapshot.exists() ? ({ id: snapshot.id, ...snapshot.data() } as Organization) : null,
          ),
        () => subscriber.next(null),
      ),
    );
  }

  /** Whether the person may do `permission` in the current organization. */
  can(permission: OrgPermission): boolean {
    return this.permissions().has(permission);
  }

  /** Works in another of the person's organizations from now on, on this device. */
  switchTo(orgId: string): void {
    const uid = this.userId();
    this.chosenOrgId.set(orgId);
    if (uid) this.storage.setItem(`${CURRENT_ORG_KEY}.${uid}`, orgId);
  }

  /**
   * Takes up the invitations waiting for the person's address, then, if they
   * belong to no organization, makes one of their own at their uid. If that
   * id is taken, because their own organization was deleted, it makes one
   * at a new id.
   */
  private async setUp(user: FirebaseUser): Promise<void> {
    try {
      if (user.email && user.emailVerified) {
        for (const { orgId, invite } of await this.organizationService.invitesFor(user.email)) {
          try {
            await this.organizationService.acceptInvite(orgId, invite, user.uid);
          } catch (error) {
            console.error('Failed to join an organization by invitation:', error);
          }
        }
      }
      if ((await this.organizationService.membershipIds(user.uid)).length > 0) return;

      const input = {
        name: personalOrganizationName(user.displayName, user.email),
        color: DEFAULT_ORG_COLOR,
      };
      try {
        await this.organizationService.createOrganization(input, user.uid, user.uid);
      } catch {
        if ((await this.organizationService.membershipIds(user.uid)).length > 0) return;
        await this.organizationService.createOrganization(input, user.uid);
      }
    } catch (error) {
      console.error('Failed to set up organizations:', error);
    }
  }
}
