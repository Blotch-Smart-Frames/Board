import { Component, signal } from '@angular/core';
import { FormField, disabled, form, max, min } from '@angular/forms/signals';
import { render, screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { HlmInput } from '@spartan-ng/helm/input';
import { NumberStepper } from './number-stepper';

@Component({
  imports: [FormField, HlmInput, NumberStepper],
  template: `
    <label for="seats">Seats</label>
    <app-number-stepper>
      <input hlmInput id="seats" type="number" [formField]="seatsForm.seats" />
    </app-number-stepper>
  `,
})
class Host {
  readonly model = signal<{ seats: number | null }>({ seats: 4 });
  readonly locked = signal(false);
  readonly seatsForm = form(this.model, (path) => {
    min(path.seats, 1);
    max(path.seats, 6);
    disabled(path.seats, () => this.locked());
  });
}

async function setUp() {
  const view = await render(Host);
  return {
    ...view,
    host: view.fixture.componentInstance,
    seats: screen.getByLabelText('Seats'),
    decrease: screen.getByRole('button', { name: 'Decrease' }),
    increase: screen.getByRole('button', { name: 'Increase' }),
  };
}

describe('NumberStepper', () => {
  it('steps the input and its form', async () => {
    const user = userEvent.setup();
    const { host, seats, decrease, increase } = await setUp();

    await user.click(increase);
    expect(seats).toHaveValue(5);
    expect(host.model().seats).toBe(5);

    await user.click(decrease);
    await user.click(decrease);
    expect(seats).toHaveValue(3);
    expect(host.model().seats).toBe(3);
  });

  it("stops at the input's limits", async () => {
    const user = userEvent.setup();
    const { seats, decrease, increase } = await setUp();

    await user.click(increase);
    await user.click(increase);
    expect(seats).toHaveValue(6);
    expect(increase).toBeDisabled();
    expect(decrease).toBeEnabled();

    await user.clear(seats);
    await user.type(seats, '1');
    expect(decrease).toBeDisabled();
    expect(increase).toBeEnabled();
  });

  it('follows changes made by the form, and starts an empty input from its minimum', async () => {
    const user = userEvent.setup();
    const { fixture, host, seats, decrease, increase } = await setUp();

    host.model.set({ seats: 6 });
    fixture.detectChanges();
    expect(increase).toBeDisabled();

    host.model.set({ seats: null });
    fixture.detectChanges();
    expect(decrease).toBeEnabled();
    expect(increase).toBeEnabled();
    await user.click(increase);
    expect(seats).toHaveValue(1);
    expect(host.model().seats).toBe(1);
  });

  it('is disabled with its input', async () => {
    const { fixture, host, decrease, increase } = await setUp();

    host.locked.set(true);
    fixture.detectChanges();

    expect(decrease).toBeDisabled();
    expect(increase).toBeDisabled();
  });

  it('groups the buttons with the input they control', async () => {
    const { decrease, increase } = await setUp();

    for (const button of [decrease, increase]) {
      expect(button).toHaveAttribute('aria-controls', 'seats');
    }
    expect(screen.getByRole('group')).toContainElement(decrease);
  });
});
