import { Injectable, computed, inject, resource } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { map } from 'rxjs';
import {
  collection,
  doc,
  orderBy,
  query,
  type DocumentReference,
  type Query,
} from 'firebase/firestore';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { AuthStore } from '../../../core/auth/auth.store';
import { OfficeService } from '../../../core/services/office.service';
import { UserService } from '../../../core/services/user.service';
import { collectionSignal, docSignal } from '../../../core/interop/signal-interop';
import { getOrderAtEnd } from '../../../shared/utils/ordering';
import {
  officeRoleOf,
  type CreateRoomInput,
  type Office,
  type OfficeRole,
  type Room,
  type UpdateOfficeInput,
  type UpdateRoomInput,
} from '../../../shared/types/board';

export type OfficeMember = {
  id: string;
  name: string;
  email: string;
  photoURL: string | null;
  role: OfficeRole;
};

const ROLE_RANK: Record<OfficeRole, number> = { owner: 0, admin: 1, member: 2 };

/**
 * Live data for the office on the current route (`rooms/:officeId`): the
 * office, its rooms and its members, plus the signed-in user's role in it.
 * Provided by the rooms page so its listeners close when you leave.
 */
@Injectable()
export class OfficeStore {
  private readonly db = inject(FIRESTORE_DB);
  private readonly route = inject(ActivatedRoute);
  private readonly authStore = inject(AuthStore);
  private readonly officeService = inject(OfficeService);
  private readonly userService = inject(UserService);

  readonly officeId = toSignal(this.route.paramMap.pipe(map((params) => params.get('officeId'))), {
    initialValue: null,
  });

  readonly currentUserId = computed(() => this.authStore.user()?.uid ?? null);

  private readonly officeRef = computed<DocumentReference | null>(() => {
    const officeId = this.officeId();
    return officeId ? doc(this.db, 'offices', officeId) : null;
  });

  private readonly roomsQuery = computed<Query | null>(() => {
    const officeId = this.officeId();
    return officeId
      ? query(collection(this.db, 'offices', officeId, 'rooms'), orderBy('order'))
      : null;
  });

  /** `undefined` while loading, `null` when it doesn't exist or you can't see it. */
  readonly office = docSignal<Office>(() => this.officeRef());
  readonly rooms = collectionSignal<Room>(() => this.roomsQuery());

  readonly role = computed<OfficeRole | null>(() => {
    const office = this.office();
    const userId = this.currentUserId();
    return office && userId ? officeRoleOf(office, userId) : null;
  });

  readonly canManage = computed(() => this.role() === 'owner' || this.role() === 'admin');

  private readonly profiles = resource({
    params: () => {
      const memberIds = this.office()?.memberIds;
      return memberIds?.length ? { memberIds } : undefined;
    },
    loader: ({ params }) => this.userService.getUsersByIds(params.memberIds),
  });

  /** Everyone in the office: owner first, then admins, then members, by name. */
  readonly members = computed<OfficeMember[]>(() => {
    const office = this.office();
    if (!office) return [];
    // A failed profile read leaves the resource in its error state, where
    // value() throws; fall back to the placeholder names instead.
    const users = this.profiles.hasValue() ? this.profiles.value() : [];
    return office.memberIds
      .map((id): OfficeMember => {
        const user = users.find((candidate) => candidate.id === id);
        return {
          id,
          name: user?.displayName || user?.email || 'Unknown user',
          email: user?.email ?? '',
          photoURL: user?.photoURL ?? null,
          role: officeRoleOf(office, id) as OfficeRole,
        };
      })
      .sort((a, b) => ROLE_RANK[a.role] - ROLE_RANK[b.role] || a.name.localeCompare(b.name));
  });

  updateOffice(updates: UpdateOfficeInput): Promise<void> {
    return this.officeService.updateOffice(this.requireOfficeId(), updates);
  }

  deleteOffice(): Promise<void> {
    return this.officeService.deleteOffice(this.requireOfficeId());
  }

  /** Adds the Board user with this email and resolves with a message to show. */
  async inviteByEmail(email: string): Promise<string> {
    const officeId = this.requireOfficeId();
    // Read before the lookup: by the time it returns, the route may show another office.
    const memberIds = this.office()?.memberIds ?? [];
    const user = await this.userService.getUserByEmail(email);
    if (!user) throw new Error(`No Board user found with email: ${email}`);
    if (memberIds.includes(user.id)) return `${email} is already in this office`;
    await this.officeService.addMember(officeId, user.id);
    return `Added ${email} to the office`;
  }

  removeMember(userId: string): Promise<void> {
    return this.officeService.removeMember(this.requireOfficeId(), userId);
  }

  setAdmin(userId: string, isAdmin: boolean): Promise<void> {
    return this.officeService.setAdmin(this.requireOfficeId(), userId, isAdmin);
  }

  leaveOffice(): Promise<void> {
    const userId = this.currentUserId();
    if (!userId) return Promise.reject(new Error('Not authenticated'));
    return this.officeService.removeMember(this.requireOfficeId(), userId);
  }

  async createRoom(input: CreateRoomInput): Promise<void> {
    const officeId = this.requireOfficeId();
    await this.officeService.createRoom(officeId, input, getOrderAtEnd(this.rooms() ?? []));
  }

  updateRoom(roomId: string, updates: UpdateRoomInput): Promise<void> {
    return this.officeService.updateRoom(this.requireOfficeId(), roomId, updates);
  }

  deleteRoom(roomId: string): Promise<void> {
    return this.officeService.deleteRoom(this.requireOfficeId(), roomId);
  }

  private requireOfficeId(): string {
    const officeId = this.officeId();
    if (!officeId) throw new Error('No office selected');
    return officeId;
  }
}
