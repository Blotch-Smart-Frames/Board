import { Component, ElementRef, afterEveryRender, computed, inject, signal } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideMinus, lucidePlus } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmButtonGroup } from '@spartan-ng/helm/button-group';
import { classes } from '@spartan-ng/helm/utils';

/** What the buttons need to know about the input. */
type InputState = { id: string; value: number; min: number; max: number; disabled: boolean };

const sameState = (a: InputState, b: InputState): boolean =>
  a.id === b.id &&
  Object.is(a.value, b.value) &&
  Object.is(a.min, b.min) &&
  Object.is(a.max, b.max) &&
  a.disabled === b.disabled;

/**
 * A number input with − and + buttons after it, in a button group:
 *
 *   <app-number-stepper>
 *     <input hlmInput id="seats" type="number" [formField]="form.seats" />
 *   </app-number-stepper>
 *
 * It wraps the input rather than replacing it, so the input keeps its label,
 * its form binding, and the browser's reading of what's typed. The buttons
 * step it as its arrow keys do, within its `min` and `max`, then send an
 * `input` event so its form sees the change.
 */
@Component({
  selector: 'app-number-stepper',
  imports: [HlmButton, NgIcon],
  hostDirectives: [HlmButtonGroup],
  providers: [provideIcons({ lucideMinus, lucidePlus })],
  template: `
    <ng-content />
    <button
      hlmBtn
      variant="outline"
      size="icon"
      type="button"
      aria-label="Decrease"
      [attr.aria-controls]="state().id"
      [disabled]="!canDecrease()"
      (click)="decrease()"
    >
      <ng-icon name="lucideMinus" />
    </button>
    <button
      hlmBtn
      variant="outline"
      size="icon"
      type="button"
      aria-label="Increase"
      [attr.aria-controls]="state().id"
      [disabled]="!canIncrease()"
      (click)="increase()"
    >
      <ng-icon name="lucidePlus" />
    </button>
  `,
})
export class NumberStepper {
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;

  /**
   * The input as last read. Its form can change it without an event, so it's
   * read again after every render.
   */
  protected readonly state = signal<InputState>(
    { id: '', value: NaN, min: NaN, max: NaN, disabled: false },
    { equal: sameState },
  );
  // NaN (empty, or no limit) never compares as at a limit.
  protected readonly canDecrease = computed(
    () => !this.state().disabled && !(this.state().value <= this.state().min),
  );
  protected readonly canIncrease = computed(
    () => !this.state().disabled && !(this.state().value >= this.state().max),
  );

  constructor() {
    // The browser's own spinner would sit inside the input, beside these buttons.
    classes(
      () =>
        '[&>input]:[appearance:textfield] [&>input::-webkit-inner-spin-button]:appearance-none [&>input::-webkit-outer-spin-button]:appearance-none',
    );
    afterEveryRender(() => {
      const input = this.input();
      this.state.set({
        id: input.id,
        value: input.valueAsNumber,
        min: parseFloat(input.min),
        max: parseFloat(input.max),
        disabled: input.disabled,
      });
    });
  }

  protected decrease(): void {
    this.input().stepDown();
    this.changed();
  }

  protected increase(): void {
    this.input().stepUp();
    this.changed();
  }

  /** The input it wraps. */
  private input(): HTMLInputElement {
    return this.host.querySelector('input')!;
  }

  private changed(): void {
    this.input().dispatchEvent(new Event('input', { bubbles: true }));
  }
}
