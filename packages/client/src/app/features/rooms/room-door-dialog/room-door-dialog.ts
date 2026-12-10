import { Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { FormField, form, maxLength, required, submit, validate } from '@angular/forms/signals';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { renderSVG } from 'uqr';
import { RoomsAdminService } from '../../../core/services/rooms-admin.service';
import { bookingErrorMessage } from '../../../core/services/rooms-booking.service';
import { HoldToConfirm } from '../../../shared/components/hold-to-confirm/hold-to-confirm';
import { MAX_DISPLAY_KEYS, type Room, type RoomDisplayKey } from '../../../shared/types/board';
import { DialogBody } from '../../../shared/components/dialog-body/dialog-body';

/**
 * A room's door: keys for displays that show its schedule (a Blotch frame's
 * Board Room widget, say), and the QR code people scan to book it or check in.
 * For office admins and room managers. Opened with `open()`.
 */
@Component({
  selector: 'app-room-door-dialog',
  imports: [
    HlmDialogImports,
    HlmButton,
    HlmFieldImports,
    HlmInput,
    HoldToConfirm,
    FormField,
    DialogBody,
  ],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-lg">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>Door display</h3>
          <p hlmDialogDescription>
            Show {{ room()?.name }}'s schedule by its door, and let people book it from a QR code.
          </p>
        </hlm-dialog-header>

        <div appDialogBody class="flex flex-col gap-4 py-2">
          <section class="flex flex-col gap-3" aria-labelledby="display-keys-heading">
            <h4 id="display-keys-heading" class="text-sm font-medium">Display keys</h4>
            <p class="text-muted-foreground text-sm">
              A display reads the room's schedule with a key: paste it into the Board Room widget on
              a Blotch frame. Each key works until you revoke it.
            </p>
            @if (keys().length > 0) {
              <ul
                class="divide-border flex flex-col divide-y rounded-md border"
                aria-label="Display keys"
              >
                @for (key of keys(); track key.id) {
                  <li class="flex items-center justify-between gap-3 px-3 py-2">
                    <div class="min-w-0">
                      <p class="truncate text-sm font-medium">{{ key.label }}</p>
                      <p class="text-muted-foreground font-mono text-xs">bdk_…{{ key.last4 }}</p>
                    </div>
                    <button
                      hlmBtn
                      variant="outline"
                      size="sm"
                      type="button"
                      class="relative isolate shrink-0 overflow-hidden"
                      [disabled]="busyKeyIds().has(key.id)"
                      [attr.aria-label]="'Hold to revoke the key for ' + key.label"
                      appHoldToConfirm
                      (confirmed)="revoke(key)"
                    >
                      <span
                        class="hold-to-confirm-fill bg-destructive/25 dark:bg-destructive/35 absolute inset-0 -z-10"
                        aria-hidden="true"
                      ></span>
                      Revoke
                    </button>
                  </li>
                }
              </ul>
            }
            @if (newKey(); as created) {
              <div class="bg-muted flex flex-col gap-2 rounded-md p-3" role="status">
                <p class="text-sm font-medium">
                  Copy the key for {{ created.label }} now. You won't see it again.
                </p>
                <div class="flex gap-2">
                  <input
                    hlmInput
                    readonly
                    class="flex-1 font-mono text-xs"
                    aria-label="New display key"
                    [value]="created.key"
                  />
                  <button hlmBtn variant="outline" type="button" (click)="copy(created.key)">
                    {{ copied() ? 'Copied' : 'Copy' }}
                  </button>
                </div>
              </div>
            }
            @if (keys().length < maxKeys) {
              <form class="flex items-end gap-2" (submit)="$event.preventDefault(); createKey()">
                <div hlmField class="flex-1">
                  <label hlmFieldLabel for="display-key-label">New key for</label>
                  <input
                    hlmInput
                    id="display-key-label"
                    placeholder="e.g. Frame by the door"
                    [formField]="keyForm.label"
                  />
                </div>
                <button hlmBtn type="submit" [disabled]="keyForm().invalid() || creating()">
                  Create key
                </button>
              </form>
            } @else {
              <p class="text-muted-foreground text-sm">
                This room has {{ maxKeys }} keys, the most it can have. Revoke one to add another.
              </p>
            }
          </section>

          <section class="flex flex-col gap-3 border-t pt-4" aria-labelledby="door-qr-heading">
            <h4 id="door-qr-heading" class="text-sm font-medium">QR code for the door</h4>
            <p class="text-muted-foreground text-sm">
              People scan it to see what's on, book the room or check in. Print it and put it by the
              door.
            </p>
            @if (qrCode(); as qr) {
              <img
                class="size-48 self-center rounded-md bg-white p-2"
                [src]="qr"
                [alt]="'QR code for ' + room()?.name"
              />
              <div class="flex flex-wrap gap-2">
                <a hlmBtn variant="outline" size="sm" [href]="qr" [download]="fileName()"
                  >Download</a
                >
                <a
                  hlmBtn
                  variant="outline"
                  size="sm"
                  target="_blank"
                  rel="noopener noreferrer"
                  [href]="doorLink()"
                  >Open the page</a
                >
                <button
                  hlmBtn
                  variant="outline"
                  size="sm"
                  type="button"
                  class="relative isolate overflow-hidden"
                  [disabled]="rotating()"
                  appHoldToConfirm
                  (confirmed)="rotate()"
                >
                  <span
                    class="hold-to-confirm-fill bg-destructive/25 dark:bg-destructive/35 absolute inset-0 -z-10"
                    aria-hidden="true"
                  ></span>
                  Hold to replace
                </button>
              </div>
              <p class="text-muted-foreground text-xs">
                Replacing the code stops every printed copy and link for this room working.
              </p>
            } @else {
              <button
                hlmBtn
                variant="outline"
                type="button"
                class="self-start"
                [disabled]="loadingLink()"
                (click)="showQrCode()"
              >
                Show QR code
              </button>
            }
          </section>

          @if (error()) {
            <p class="text-destructive text-sm" role="alert">{{ error() }}</p>
          }
        </div>

        <hlm-dialog-footer>
          <button hlmBtn type="button" (click)="close()">Done</button>
        </hlm-dialog-footer>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class RoomDoorDialog {
  /** Set whenever the dialog is open: it's opened from an office's page. */
  readonly officeId = input.required<string | null>();
  /** The room, kept live so keys appear and disappear as they're created and revoked. */
  readonly room = input<Room>();

  private readonly admin = inject(RoomsAdminService);
  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  protected readonly maxKeys = MAX_DISPLAY_KEYS;
  protected readonly keys = computed(() => this.room()?.displayKeys ?? []);

  protected readonly keyModel = signal({ label: '' });
  protected readonly keyForm = form(this.keyModel, (path) => {
    required(path.label);
    validate(path.label, ({ value }) =>
      value() && !value().trim() ? { kind: 'blank', message: 'Name the display' } : null,
    );
    maxLength(path.label, 60);
  });

  protected readonly newKey = signal<{ label: string; key: string } | null>(null);
  protected readonly copied = signal(false);
  /**
   * The form's own submitting state, not one reset on reopening: while an earlier
   * key is still being made, `submit()` ignores another, so Create key waits for it.
   */
  protected readonly creating = computed(() => this.keyForm().submitting());
  protected readonly busyKeyIds = signal<ReadonlySet<string>>(new Set());
  /** The door link on show, and the room's door-token version it was made for. */
  private readonly shownLink = signal<{ url: string; version: number } | null>(null);
  private readonly doorTokenVersion = computed(() => this.room()?.doorTokenVersion ?? 0);
  /**
   * Replacing the room's QR code, from another admin's dialog say, retires this
   * link, so it's hidden once the room's version passes the one it was made for.
   */
  protected readonly doorLink = computed(() => {
    const link = this.shownLink();
    return link && link.version >= this.doorTokenVersion() ? link.url : null;
  });
  protected readonly loadingLink = signal(false);
  protected readonly rotating = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly qrCode = computed(() => {
    const link = this.doorLink();
    return link
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderSVG(link, { border: 2 }))}`
      : null;
  });
  protected readonly fileName = computed(
    () => `${(this.room()?.name ?? 'room').replace(/[^\w-]+/g, '-')}-qr-code.svg`,
  );

  /**
   * Counts openings. The dialog can be closed and reopened (for another room)
   * while a call is still running, and its result must not land in the new one.
   */
  private session = 0;

  open(): void {
    this.session += 1;
    this.keyForm().reset({ label: '' });
    this.newKey.set(null);
    this.copied.set(false);
    this.busyKeyIds.set(new Set());
    this.shownLink.set(null);
    this.loadingLink.set(false);
    this.rotating.set(false);
    this.error.set(null);
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  private roomRef() {
    return { officeId: this.officeId() as string, roomId: (this.room() as Room).id };
  }

  /** Runs `action` for this opening, showing its error unless the dialog was reopened. */
  private async run(action: (current: () => boolean) => Promise<void>): Promise<void> {
    const session = this.session;
    const current = () => session === this.session;
    this.error.set(null);
    try {
      await action(current);
    } catch (err) {
      console.error('Door display change failed:', err);
      if (current()) this.error.set(bookingErrorMessage(err));
    }
  }

  protected async createKey(): Promise<void> {
    await submit(this.keyForm, async () => {
      const label = this.keyModel().label.trim();
      await this.run(async (current) => {
        const { key } = await this.admin.createDisplayKey(this.roomRef(), label);
        if (!current()) return;
        this.newKey.set({ label, key });
        this.copied.set(false);
        this.keyForm().reset({ label: '' });
      });
    });
  }

  protected async copy(key: string): Promise<void> {
    await navigator.clipboard.writeText(key);
    this.copied.set(true);
  }

  protected async revoke(key: RoomDisplayKey): Promise<void> {
    const mark = (busy: boolean) =>
      this.busyKeyIds.update((ids) => {
        const next = new Set(ids);
        if (busy) next.add(key.id);
        else next.delete(key.id);
        return next;
      });
    mark(true);
    await this.run(async (current) => {
      try {
        await this.admin.revokeDisplayKey(this.roomRef(), key.id);
      } finally {
        if (current()) mark(false);
      }
    });
  }

  protected async showQrCode(): Promise<void> {
    this.loadingLink.set(true);
    const version = this.doorTokenVersion();
    await this.run(async (current) => {
      try {
        const url = await this.admin.getDoorLink(this.roomRef());
        if (current()) this.shownLink.set({ url, version });
      } finally {
        if (current()) this.loadingLink.set(false);
      }
    });
  }

  protected async rotate(): Promise<void> {
    this.rotating.set(true);
    // Replacing bumps the room's version, and the new link is made for that one.
    const version = this.doorTokenVersion() + 1;
    await this.run(async (current) => {
      try {
        const url = await this.admin.rotateDoorLinks(this.roomRef());
        if (current()) this.shownLink.set({ url, version });
      } finally {
        if (current()) this.rotating.set(false);
      }
    });
  }
}
