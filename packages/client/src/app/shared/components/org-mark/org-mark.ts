import { Component, computed, input } from '@angular/core';
import { DEFAULT_ORG_COLOR } from '../../types/board';
import { getContrastColor } from '../../utils/color-utils';
import { getInitials } from '../../utils/user-display';

const SIZES = {
  xs: 'size-4 rounded-[0.3rem] text-[0.5rem]',
  sm: 'size-6 rounded-md text-[0.625rem]',
  md: 'size-8 rounded-lg text-xs',
  lg: 'size-12 rounded-xl text-base',
} as const;

/**
 * An organization's mark: its initials on its color. Decorative, since the
 * organization's name is always written beside it or given to whatever holds it.
 */
@Component({
  selector: 'app-org-mark',
  host: {
    'aria-hidden': 'true',
    class: 'inline-flex shrink-0 items-center justify-center font-semibold leading-none shadow-sm',
    '[class]': 'sizeClass()',
    '[style.background-color]': 'background()',
    '[style.color]': 'foreground()',
  },
  template: `{{ initials() }}`,
})
export class OrgMark {
  readonly name = input.required<string>();
  readonly color = input<string | null | undefined>(DEFAULT_ORG_COLOR);
  readonly size = input<keyof typeof SIZES>('sm');

  protected readonly initials = computed(() => getInitials(this.name()));
  protected readonly background = computed(() => this.color() || DEFAULT_ORG_COLOR);
  protected readonly foreground = computed(() => getContrastColor(this.background()));
  protected readonly sizeClass = computed(() => SIZES[this.size()]);
}
