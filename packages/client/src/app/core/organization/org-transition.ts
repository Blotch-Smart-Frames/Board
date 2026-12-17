import { Service, signal } from '@angular/core';

/** What the transition shows of an organization. */
export type OrgFace = { name: string; color: string };

/** A switch for the transition to show: from one organization, if any, to another. */
export type OrgTransitionRequest = {
  from: OrgFace | null;
  to: OrgFace;
  /**
   * Called once, when the new organization takes over the screen, so the page
   * underneath changes while it's hidden.
   */
  midpoint: () => void;
};

export type PlayingTransition = OrgTransitionRequest & {
  /** Tells whoever asked that it has finished. */
  finish: () => void;
};

/**
 * Hands switches of organization to the overlay that animates them
 * (`app-org-transition`), and tells the caller when the animation is over.
 */
@Service()
export class OrgTransition {
  private readonly playing = signal<PlayingTransition | null>(null);

  /** The transition playing now, or null. */
  readonly current = this.playing.asReadonly();

  /** Plays a switch, resolving when it has finished. One plays at a time. */
  play(request: OrgTransitionRequest): Promise<void> {
    // A switch asked for while another plays finishes the one before it.
    this.playing()?.finish();
    return new Promise((resolve) => {
      let midpointDone = false;
      let finished = false;
      const transition: PlayingTransition = {
        ...request,
        midpoint: () => {
          if (midpointDone) return;
          midpointDone = true;
          request.midpoint();
        },
        finish: () => {
          if (finished) return;
          finished = true;
          // However it ended, the switch itself has happened.
          transition.midpoint();
          // play() finishes the one before it before showing the next, so this is the one showing.
          this.playing.set(null);
          resolve();
        },
      };
      this.playing.set(transition);
    });
  }
}
