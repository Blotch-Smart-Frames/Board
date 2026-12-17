import { render } from '@testing-library/angular';
import { OrgMark } from './org-mark';

describe('OrgMark', () => {
  it("shows the organization's initials on its color, hidden from screen readers", async () => {
    const { container } = await render(OrgMark, {
      inputs: { name: 'Acme Robotics', color: '#ef4444', size: 'lg' },
    });

    expect(container.textContent?.trim()).toBe('AR');
    const host = container as HTMLElement;
    expect(host).toHaveAttribute('aria-hidden', 'true');
    expect(host.style.backgroundColor).toBe('rgb(239, 68, 68)');
    expect(host.className).toContain('size-12');
  });

  it('falls back to the default color when it has none', async () => {
    const { container } = await render(OrgMark, { inputs: { name: 'Solo', color: null } });
    const host = container as HTMLElement;

    expect(host.style.backgroundColor).toBe('rgb(99, 102, 241)');
    expect(host.className).toContain('size-6');
    expect(host.textContent?.trim()).toBe('SO');
  });
});
