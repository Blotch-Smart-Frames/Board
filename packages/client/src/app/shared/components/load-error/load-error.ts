import { Component, input, output } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideCloudAlert } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmEmptyImports } from '@spartan-ng/helm/empty';

/**
 * In place of data that couldn't be read: says so, rather than showing an
 * empty result, and offers to try again.
 */
@Component({
  selector: 'app-load-error',
  imports: [NgIcon, HlmButton, HlmEmptyImports],
  providers: [provideIcons({ lucideCloudAlert })],
  template: `
    <hlm-empty role="alert">
      <hlm-empty-header>
        <hlm-empty-media variant="icon">
          <ng-icon name="lucideCloudAlert" />
        </hlm-empty-media>
        <div hlmEmptyTitle>{{ title() }}</div>
        <div hlmEmptyDescription>{{ description() }}</div>
      </hlm-empty-header>
      <hlm-empty-content>
        <button hlmBtn variant="outline" type="button" (click)="retry.emit()">Retry</button>
      </hlm-empty-content>
    </hlm-empty>
  `,
})
export class LoadError {
  readonly title = input.required<string>();
  readonly description = input('Check your connection, then try again.');
  readonly retry = output();
}
