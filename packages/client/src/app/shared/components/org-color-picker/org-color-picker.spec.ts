import { Component, signal } from '@angular/core';
import { render, screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { OrgColorPicker } from './org-color-picker';

@Component({
  imports: [OrgColorPicker],
  template: `
    <span id="label">Color</span>
    <app-org-color-picker [(value)]="color" labelledBy="label" [disabled]="disabled()" />
  `,
})
class Host {
  readonly color = signal('#6366f1');
  readonly disabled = signal(false);
}

describe('OrgColorPicker', () => {
  it('offers every color by name, ticking the one picked, and picks another', async () => {
    const user = userEvent.setup();
    const { fixture } = await render(Host);

    expect(screen.getByRole('radiogroup', { name: 'Color' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(10);
    expect(screen.getByRole('radio', { name: 'Indigo' })).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getByRole('radio', { name: 'Yellow' }));

    expect(fixture.componentInstance.color()).toBe('#eab308');
    expect(screen.getByRole('radio', { name: 'Yellow' })).toHaveAttribute('aria-checked', 'true');
    // Dark initials on a light color, light ones on a dark color.
    expect(screen.getByRole('radio', { name: 'Yellow' }).style.color).toBe('black');
    expect(screen.getByRole('radio', { name: 'Indigo' }).style.color).toBe('white');
  });

  it('can be turned off', async () => {
    const { fixture } = await render(Host);
    fixture.componentInstance.disabled.set(true);
    fixture.detectChanges();

    for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled();
  });
});
