import { TestBed } from '@angular/core/testing';
import { render, screen } from '@testing-library/angular';
import { OrgTransition } from '../../core/organization/org-transition';
import {
  CAN_DRAW_3D,
  FADE_MS,
  HOLD_MS,
  ORG_TRANSITION_SCENE,
  OrgTransitionOverlay,
} from './org-transition-overlay';

/** Stands in for the 3D scene, which needs WebGL that jsdom hasn't got. */
const playOrgTransition = vi.fn<(canvas: HTMLCanvasElement, playing: unknown) => Promise<void>>();

const acme = { name: 'Acme', color: '#ef4444' };
const globe = { name: 'Globe', color: '#22c55e' };

function stubReducedMotion(reduced: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({ matches: reduced && query.includes('reduce') })),
  );
}

/** Loads the stand-in scene. */
const loadScene = vi.fn(() => Promise.resolve({ playOrgTransition }));

async function setup({ canDraw3d = true } = {}) {
  const view = await render(OrgTransitionOverlay, {
    providers: [
      { provide: ORG_TRANSITION_SCENE, useValue: loadScene },
      { provide: CAN_DRAW_3D, useValue: () => canDraw3d },
    ],
  });
  const transition = TestBed.inject(OrgTransition);
  const midpoint = vi.fn();
  /** Asks for a switch, and renders the overlay starting it. */
  const play = () => {
    const played = transition.play({ from: acme, to: globe, midpoint });
    view.fixture.detectChanges();
    return played;
  };
  return { ...view, transition, midpoint, play };
}

const announcement = () => document.querySelector('[aria-live="polite"]')!;

describe('OrgTransitionOverlay', () => {
  beforeEach(() => {
    playOrgTransition.mockReset();
    loadScene.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows nothing while no switch plays', async () => {
    stubReducedMotion(false);
    await setup();

    expect(screen.queryByTestId('org-transition')).not.toBeInTheDocument();
    expect(announcement()).toHaveTextContent('');
  });

  it('plays the 3D switch on its canvas, and announces where the person is now', async () => {
    stubReducedMotion(false);
    let finishScene!: () => void;
    playOrgTransition.mockImplementation(
      () => new Promise<void>((resolve) => (finishScene = resolve)),
    );
    const { play, transition, midpoint, fixture } = await setup();

    const played = play();
    await vi.waitFor(() => expect(playOrgTransition).toHaveBeenCalled());

    const [canvas, playing] = playOrgTransition.mock.calls[0]!;
    expect(canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(canvas).toHaveAttribute('aria-hidden', 'true');
    expect(playing).toMatchObject({ from: acme, to: globe });
    expect(screen.getByTestId('org-transition')).toBeInTheDocument();
    expect(announcement()).toHaveTextContent('Switching to Globe');

    finishScene();
    await played;
    fixture.detectChanges();

    expect(midpoint).toHaveBeenCalledTimes(1);
    expect(transition.current()).toBeNull();
    expect(screen.queryByTestId('org-transition')).not.toBeInTheDocument();
    expect(announcement()).toHaveTextContent('Switched to Globe');
  });

  it('starts each switch once, however often it renders', async () => {
    stubReducedMotion(false);
    playOrgTransition.mockReturnValue(new Promise<void>(() => undefined));
    const { play, fixture } = await setup();

    void play();
    await vi.waitFor(() => expect(playOrgTransition).toHaveBeenCalled());
    fixture.detectChanges();
    await fixture.whenStable();

    expect(playOrgTransition).toHaveBeenCalledTimes(1);
  });

  it('fades to the new name for people who ask for less motion, switching while covered', async () => {
    stubReducedMotion(true);
    vi.useFakeTimers();
    const { play, midpoint, fixture } = await setup();

    const played = play();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    expect(playOrgTransition).not.toHaveBeenCalled();
    expect(screen.getByText('Globe')).toBeInTheDocument();
    expect(screen.getByTestId('org-transition').querySelector('canvas')).toBeNull();
    expect(midpoint).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(FADE_MS);
    expect(midpoint).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(HOLD_MS);
    fixture.detectChanges();
    expect(screen.getByText('Globe').parentElement).toHaveClass('fade-out');

    await vi.advanceTimersByTimeAsync(FADE_MS);
    await played;
    fixture.detectChanges();
    expect(screen.queryByTestId('org-transition')).not.toBeInTheDocument();
    expect(announcement()).toHaveTextContent('Switched to Globe');
  });

  it('fades quietly, without loading the scene, when the browser has no WebGL 2', async () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const error = vi.spyOn(console, 'error');
    const { play, midpoint, fixture } = await setup({ canDraw3d: false });

    const played = play();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(screen.getByText('Globe')).toBeInTheDocument();
    expect(screen.getByTestId('org-transition').querySelector('canvas')).toBeNull();

    await vi.advanceTimersByTimeAsync(FADE_MS + HOLD_MS + FADE_MS);
    await played;
    expect(midpoint).toHaveBeenCalledTimes(1);
    expect(loadScene).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('fades instead, and says why, when the 3D switch fails to draw', async () => {
    stubReducedMotion(false);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    playOrgTransition.mockRejectedValue(new Error('WebGL unavailable'));
    const { play, midpoint, fixture } = await setup();

    const played = play();
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    fixture.detectChanges();
    expect(screen.getByText('Globe')).toBeInTheDocument();

    await played;
    expect(midpoint).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});

describe('CAN_DRAW_3D', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Makes every canvas answer a WebGL 2 request with `context`. */
  const stubWebGl2 = (context: unknown) =>
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);

  it('says yes when a canvas can draw WebGL 2, and gives that context back', () => {
    const loseContext = vi.fn();
    const getContext = stubWebGl2({ getExtension: () => ({ loseContext }) });

    expect(TestBed.inject(CAN_DRAW_3D)()).toBe(true);
    expect(getContext).toHaveBeenCalledWith('webgl2');
    expect(loseContext).toHaveBeenCalledTimes(1);
  });

  it('says yes when the context has no way to be given back early', () => {
    stubWebGl2({ getExtension: () => null });

    expect(TestBed.inject(CAN_DRAW_3D)()).toBe(true);
  });

  it('says no when a canvas cannot draw WebGL 2', () => {
    stubWebGl2(null);

    expect(TestBed.inject(CAN_DRAW_3D)()).toBe(false);
  });
});

describe('ORG_TRANSITION_SCENE', () => {
  it('loads the 3D scene when first asked', async () => {
    const scene = await TestBed.inject(ORG_TRANSITION_SCENE)();

    expect(scene.playOrgTransition).toBeTypeOf('function');
  });
});
