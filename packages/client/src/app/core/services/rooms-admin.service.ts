import { Service, inject } from '@angular/core';
import { httpsCallable } from 'firebase/functions';
import { FIREBASE_FUNCTIONS } from '../firebase/firebase.config';
import type {
  CreateDisplayKeyResult,
  DoorLinkResult,
  GoogleCalendarOption,
  GoogleCalendarsResult,
  GoogleConnectResult,
  RoomsAdminRequest,
} from '../../shared/types/board';

type RoomRef = { officeId: string; roomId: string };

/**
 * Office and room settings only the functions can change, through the
 * `roomsAdmin` callable: door display keys, the links behind a room's QR
 * code, and the office's Google account and the calendars rooms use.
 */
@Service()
export class RoomsAdminService {
  private readonly functions = inject(FIREBASE_FUNCTIONS);

  private async call<T>(request: RoomsAdminRequest): Promise<T> {
    const call = httpsCallable<RoomsAdminRequest, T>(this.functions, 'roomsAdmin');
    return (await call(request)).data;
  }

  /** Creates a display key. The key is in the result, and only there. */
  createDisplayKey(room: RoomRef, label: string): Promise<CreateDisplayKeyResult> {
    return this.call({ action: 'createDisplayKey', ...room, label });
  }

  async revokeDisplayKey(room: RoomRef, keyId: string): Promise<void> {
    await this.call({ action: 'revokeDisplayKey', ...room, keyId });
  }

  /** The room's QR code link, which keeps working until the links are replaced. */
  async getDoorLink(room: RoomRef): Promise<string> {
    return (await this.call<DoorLinkResult>({ action: 'getDoorLink', ...room })).url;
  }

  /** Retires the room's QR codes and links, returning the new link. */
  async rotateDoorLinks(room: RoomRef): Promise<string> {
    return (await this.call<DoorLinkResult>({ action: 'rotateDoorLinks', ...room })).url;
  }

  /** The Google page where an admin signs in to connect an account to the office. */
  async startGoogleConnect(officeId: string): Promise<string> {
    return (await this.call<GoogleConnectResult>({ action: 'startGoogleConnect', officeId })).url;
  }

  /** Unlinks every room's calendar and revokes Board's access to the account. */
  async disconnectGoogle(officeId: string): Promise<void> {
    await this.call({ action: 'disconnectGoogle', officeId });
  }

  async listGoogleCalendars(officeId: string): Promise<GoogleCalendarOption[]> {
    return (await this.call<GoogleCalendarsResult>({ action: 'listGoogleCalendars', officeId }))
      .calendars;
  }

  async linkCalendar(room: RoomRef, calendarId: string): Promise<void> {
    await this.call({ action: 'linkCalendar', ...room, calendarId });
  }

  async unlinkCalendar(room: RoomRef): Promise<void> {
    await this.call({ action: 'unlinkCalendar', ...room });
  }
}
