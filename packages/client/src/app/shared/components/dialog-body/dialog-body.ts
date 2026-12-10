import { Directive } from '@angular/core';

/**
 * The middle of a dialog, between `hlm-dialog-header` and `hlm-dialog-footer`.
 * When the dialog is too tall for the screen, only this part scrolls, so the
 * title and the buttons stay in view. Its edges fade where there's more to
 * scroll to (Spartan's `scroll-fade`), and it runs to the dialog's sides so the
 * scrolling content isn't cut off short of them.
 *
 * A form that holds the footer too needs `flex min-h-0 flex-col` so this can
 * shrink inside it.
 */
@Directive({
  selector: '[appDialogBody]',
  host: { class: 'scroll-fade no-scrollbar -mx-4 min-h-0 overflow-y-auto px-4' },
})
export class DialogBody {}
