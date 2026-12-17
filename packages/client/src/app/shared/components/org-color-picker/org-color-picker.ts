import { Component, input, model } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideCheck } from '@ng-icons/lucide';
import { ORG_COLORS, orgColorName } from '../../types/board';
import { getContrastColor } from '../../utils/color-utils';

/** Picks one of the colors an organization can take, each named for screen readers. */
@Component({
  selector: 'app-org-color-picker',
  imports: [NgIcon],
  providers: [provideIcons({ lucideCheck })],
  template: `
    <div class="flex flex-wrap gap-1.5" role="radiogroup" [attr.aria-labelledby]="labelledBy()">
      @for (color of colors; track color) {
        <button
          type="button"
          role="radio"
          class="focus-visible:ring-ring flex size-7 items-center justify-center rounded-md transition-transform outline-none hover:scale-110 focus-visible:ring-2 focus-visible:ring-offset-2"
          [style.background-color]="color"
          [style.color]="contrast(color)"
          [class.ring-2]="color === value()"
          [class.ring-foreground]="color === value()"
          [class.ring-offset-2]="color === value()"
          [attr.aria-checked]="color === value()"
          [attr.aria-label]="colorName(color)"
          [disabled]="disabled()"
          (click)="value.set(color)"
        >
          @if (color === value()) {
            <ng-icon name="lucideCheck" class="text-sm" />
          }
        </button>
      }
    </div>
  `,
})
export class OrgColorPicker {
  readonly value = model.required<string>();
  /** The id of what labels the picker. */
  readonly labelledBy = input.required<string>();
  readonly disabled = input(false);

  protected readonly colors = ORG_COLORS;
  protected readonly colorName = orgColorName;

  protected contrast(color: string): string {
    return getContrastColor(color);
  }
}
