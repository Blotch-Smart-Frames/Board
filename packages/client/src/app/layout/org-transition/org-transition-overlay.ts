import { DOCUMENT } from '@angular/common';
import {
  Component,
  ElementRef,
  InjectionToken,
  afterRenderEffect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { OrgTransition, type PlayingTransition } from '../../core/organization/org-transition';
import { OrgMark } from '../../shared/components/org-mark/org-mark';

/** How long the plain switch (reduced motion, or no WebGL) takes to fade in, and out. */
export const FADE_MS = 160;
/** How long it holds the new organization's name between. */
export const HOLD_MS = 420;

/** Loads the 3D scene, which happens only when someone first switches organization. */
export const ORG_TRANSITION_SCENE = new InjectionToken<
  () => Promise<Pick<typeof import('./org-transition-scene'), 'playOrgTransition'>>
>('ORG_TRANSITION_SCENE', {
  providedIn: 'root',
  factory: () => () => import('./org-transition-scene'),
});

/**
 * Whether the browser can draw the 3D scene, which needs WebGL 2. It asks on
 * a canvas of its own and gives that context straight back, so a browser
 * without WebGL 2, or whose graphics driver is blocked, fades instead without
 * loading the scene or logging an error.
 */
export const CAN_DRAW_3D = new InjectionToken<() => boolean>('CAN_DRAW_3D', {
  providedIn: 'root',
  factory: () => {
    const document = inject(DOCUMENT);
    return () => {
      const gl = document.createElement('canvas').getContext('webgl2');
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      return gl !== null;
    };
  },
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Covers the app while the organization switches: a 3D scene in which the
 * old organization's mark turns over into the new one's, or, for people who
 * ask for less motion or whose browser has no WebGL, a plain fade to the new
 * organization's name. Either way the page underneath changes while hidden,
 * and screen readers hear which organization they're in now.
 */
@Component({
  selector: 'app-org-transition',
  imports: [OrgMark],
  styles: `
    .fade-in {
      animation: org-fade ${FADE_MS}ms ease-out both;
    }
    .fade-out {
      animation: org-fade ${FADE_MS}ms ease-in reverse both;
    }
    @keyframes org-fade {
      from {
        opacity: 0;
      }
    }
  `,
  template: `
    @if (transition.current(); as playing) {
      <div class="fixed inset-0 z-100 cursor-progress" data-testid="org-transition">
        @if (plain()) {
          <div
            class="bg-background/95 absolute inset-0 flex flex-col items-center justify-center gap-4 backdrop-blur-sm"
            [class.fade-in]="!leaving()"
            [class.fade-out]="leaving()"
          >
            <app-org-mark [name]="playing.to.name" [color]="playing.to.color" size="lg" />
            <p class="text-lg font-semibold">{{ playing.to.name }}</p>
          </div>
        } @else {
          <canvas #canvas class="absolute inset-0 size-full" aria-hidden="true"></canvas>
        }
      </div>
    }
    <p class="sr-only" aria-live="polite">{{ announcement() }}</p>
  `,
})
export class OrgTransitionOverlay {
  protected readonly transition = inject(OrgTransition);
  private readonly window = inject(DOCUMENT).defaultView!;
  private readonly loadScene = inject(ORG_TRANSITION_SCENE);
  private readonly canDraw3d = inject(CAN_DRAW_3D);
  /* v8 ignore start -- Angular's viewChild signal getter is not tracked as invoked by V8 in tests @preserve */
  private readonly canvas = viewChild<ElementRef<HTMLCanvasElement>>('canvas');
  /* v8 ignore stop -- @preserve */

  /** Whether this switch is the plain fade rather than the 3D scene. */
  protected readonly plain = signal(false);
  protected readonly leaving = signal(false);
  protected readonly announcement = signal('');

  /** The switch being shown, so each one is started once. */
  private started: PlayingTransition | null = null;

  constructor() {
    afterRenderEffect(() => {
      const playing = this.transition.current();
      if (!playing || playing === this.started) return;
      this.started = playing;
      untracked(() => void this.show(playing));
    });
  }

  private async show(playing: PlayingTransition): Promise<void> {
    this.leaving.set(false);
    this.announcement.set(`Switching to ${playing.to.name}`);
    try {
      const canvas = this.canvas()?.nativeElement;
      const reduced = this.window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (canvas && !reduced && this.canDraw3d()) {
        try {
          const { playOrgTransition } = await this.loadScene();
          await playOrgTransition(canvas, playing);
          return;
        } catch (error) {
          console.error('Could not play the organization transition:', error);
        }
      }
      await this.fade(playing);
    } finally {
      this.announcement.set(`Switched to ${playing.to.name}`);
      playing.finish();
    }
  }

  /** The plain switch: fade in, switch underneath, hold, fade out. */
  private async fade(playing: PlayingTransition): Promise<void> {
    this.plain.set(true);
    await wait(FADE_MS);
    playing.midpoint();
    await wait(HOLD_MS);
    this.leaving.set(true);
    await wait(FADE_MS);
    this.plain.set(false);
  }
}
