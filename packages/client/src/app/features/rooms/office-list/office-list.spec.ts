import { provideRouter } from '@angular/router';
import { render, screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { OfficeList } from './office-list';
import type { Office } from '../../../shared/types/board';

const offices = [
  { id: 'hq', name: 'HQ' },
  { id: 'studio', name: 'Studio' },
] as Office[];

describe('OfficeList', () => {
  it('links to each office', async () => {
    await render(OfficeList, { inputs: { offices }, providers: [provideRouter([])] });

    expect(screen.getByRole('link', { name: 'HQ' })).toHaveAttribute('href', '/rooms/hq');
    expect(screen.getByRole('link', { name: 'Studio' })).toHaveAttribute('href', '/rooms/studio');
  });

  it('shows placeholder offices while loading', async () => {
    await render(OfficeList, {
      inputs: { offices: [], loading: true },
      providers: [provideRouter([])],
    });

    expect(screen.getByRole('status', { name: 'Loading offices' })).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('asks to create an office', async () => {
    const user = userEvent.setup();
    const create = vi.fn();
    await render(OfficeList, {
      inputs: { offices },
      on: { create },
      providers: [provideRouter([])],
    });

    await user.click(screen.getByRole('button', { name: 'New office' }));

    expect(create).toHaveBeenCalledTimes(1);
  });
});
