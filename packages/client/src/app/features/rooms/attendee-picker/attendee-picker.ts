import { Component, computed, input, model, signal } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideX } from '@ng-icons/lucide';
import { BrnComboboxChipRemove } from '@spartan-ng/brain/combobox';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmComboboxImports } from '@spartan-ng/helm/combobox';
import { MAX_BOOKING_ATTENDEES } from '../../../shared/types/board';
import { UserAvatar } from '../../../shared/components/user-avatar/user-avatar';
import { EMAIL_PATTERN, samePerson, type AttendeeChoice } from '../data/attendees';

/**
 * Picks who's coming to a meeting, as chips: people in the office's
 * organization by name or address, and, for a role that may add people from
 * outside it, anyone else by typing their email address. Those are marked
 * external.
 */
@Component({
  selector: 'app-attendee-picker',
  imports: [HlmBadge, HlmComboboxImports, BrnComboboxChipRemove, HlmButton, NgIcon, UserAvatar],
  providers: [provideIcons({ lucideX })],
  template: `
    <hlm-combobox-multiple
      autoHighlight
      [value]="value()"
      [search]="search()"
      [filter]="filter"
      [isItemEqualToValue]="same"
      [disabled]="disabled()"
      (searchChange)="search.set($event)"
      (valueChange)="value.set($event ?? [])"
    >
      <hlm-combobox-chips class="min-h-9 w-full">
        <ng-template hlmComboboxValues let-values>
          @for (person of values; track $index) {
            <hlm-combobox-chip
              [value]="person"
              [showRemove]="false"
              [attr.title]="
                person.uid ? person.email : person.email + ', from outside the organization'
              "
            >
              {{ person.name }}
              @if (!person.uid) {
                <span class="text-muted-foreground text-xs">External</span>
              }
              <button
                brnComboboxChipRemove
                hlmBtn
                variant="ghost"
                size="icon-xs"
                class="-ms-1 opacity-50 hover:opacity-100"
                data-slot="combobox-chip-remove"
                [attr.aria-label]="'Remove ' + person.name"
              >
                <ng-icon name="lucideX" />
              </button>
            </hlm-combobox-chip>
          }
        </ng-template>
        <input
          hlmComboboxChipInput
          [id]="inputId()"
          [attr.aria-label]="ariaLabel()"
          [placeholder]="full() ? '' : 'Add people by name or email'"
        />
      </hlm-combobox-chips>
      <hlm-combobox-content *hlmComboboxPortal>
        <hlm-combobox-empty>
          @if (allowGuests()) {
            Type an email address to add someone from outside the organization.
          } @else {
            Your role can only add people in the organization.
          }
        </hlm-combobox-empty>
        <div hlmComboboxList>
          @if (guest(); as guest) {
            <!-- One already picked shows as picked, and choosing it takes them off. -->
            @if (isPicked(guest)) {
              <hlm-combobox-item [value]="guest">
                {{ guest.email }}
                <span hlmBadge variant="outline" class="ms-auto">External</span>
              </hlm-combobox-item>
            } @else {
              <hlm-combobox-item [value]="guest" [disabled]="full()">
                Add {{ guest.email }}
                <span hlmBadge variant="outline" class="ms-auto">External</span>
              </hlm-combobox-item>
            }
          }
          @for (person of people(); track person.uid) {
            <hlm-combobox-item [value]="person" [disabled]="full() && !isPicked(person)">
              <app-user-avatar size="small" [name]="person.name" [photoURL]="person.photoURL" />
              <span class="flex min-w-0 flex-col">
                <span class="truncate">{{ person.name }}</span>
                @if (person.email && person.email !== person.name) {
                  <span class="text-muted-foreground truncate text-xs">{{ person.email }}</span>
                }
              </span>
            </hlm-combobox-item>
          }
        </div>
      </hlm-combobox-content>
    </hlm-combobox-multiple>
    @if (full()) {
      <p class="text-muted-foreground mt-1.5 text-xs">
        That's the most a meeting can list: {{ max }} people.
      </p>
    }
  `,
})
export class AttendeePicker {
  /** Who's picked. */
  readonly value = model<AttendeeChoice[]>([]);
  /** The people in the office's organization, to pick from. */
  readonly people = input<readonly AttendeeChoice[]>([]);
  /** Whether people from outside the organization can be added by address. */
  readonly allowGuests = input(true);
  readonly inputId = input('attendees');
  readonly ariaLabel = input<string | null>(null);
  readonly disabled = input(false);

  protected readonly max = MAX_BOOKING_ATTENDEES;
  protected readonly search = signal('');
  protected readonly full = computed(() => this.value().length >= MAX_BOOKING_ATTENDEES);

  /**
   * An address typed in that isn't anyone's in the organization, offered as a
   * guest from outside it, when guests are allowed. An address in the
   * organization finds that person instead.
   */
  protected readonly guest = computed<AttendeeChoice | null>(() => {
    const email = this.search().trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email) || !this.allowGuests()) return null;
    if (this.people().some((person) => person.email?.toLowerCase() === email)) return null;
    return { uid: null, name: email, email };
  });

  protected readonly same = (a: AttendeeChoice, b: AttendeeChoice | null | undefined): boolean =>
    !!b && samePerson(a, b);

  /** By name or address, anywhere in either. */
  protected readonly filter = (person: AttendeeChoice, search: string): boolean => {
    const typed = search.trim().toLowerCase();
    if (!typed) return true;
    return (
      person.name.toLowerCase().includes(typed) ||
      (person.email?.toLowerCase().includes(typed) ?? false)
    );
  };

  protected isPicked(person: AttendeeChoice): boolean {
    return this.value().some((picked) => samePerson(picked, person));
  }
}
