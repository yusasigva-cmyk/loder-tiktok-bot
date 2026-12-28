/**
 * Central Single-Active-Audio Manager.
 *
 * Golden invariant:
 *   At any instant in time, AT MOST ONE HTMLVideoElement may be unmuted/playing.
 *   Previous audio is ALWAYS silenced and paused BEFORE the new active video begins.
 *   All audio stops immediately when the document moves to background or leaves the feed.
 */
class CentralAudioManager {
  private elements = new Map<string, HTMLVideoElement>();
  private activeId: string | null = null;
  private isMuted = false; // Sound ON by default per user spec
  private visibilityBound = false;

  constructor() {
    this.bindVisibilityListeners();
  }

  private bindVisibilityListeners() {
    if (this.visibilityBound || typeof document === 'undefined') return;
    this.visibilityBound = true;

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.pauseAll();
      }
    });

    window.addEventListener('pagehide', () => {
      this.pauseAll();
    });
  }

  public register(id: string, element: HTMLVideoElement): void {
    const existing = this.elements.get(id);
    if (existing && existing !== element) {
      this.silenceElement(existing);
    }
    this.elements.set(id, element);

    // If this element is NOT the currently active video, ensure it starts completely silent
    if (id !== this.activeId) {
      this.silenceElement(element);
    }
  }

  public unregister(id: string): void {
    const el = this.elements.get(id);
    if (el) {
      this.silenceElement(el);
      this.elements.delete(id);
    }
    if (this.activeId === id) {
      this.activeId = null;
    }
  }

  private silenceElement(el: HTMLVideoElement): void {
    try {
      el.muted = true;
      el.volume = 0;
      if (!el.paused) {
        el.pause();
      }
    } catch {
      // Element may already be detached
    }
  }

  /**
   * Immediately silences and pauses EVERY registered element except optional keepId.
   */
  public stopAllExcept(keepId: string | null): void {
    for (const [id, el] of this.elements.entries()) {
      if (id !== keepId) {
        this.silenceElement(el);
      }
    }
  }

  public pauseAll(): void {
    this.stopAllExcept(null);
  }

  /**
   * Makes `id` the sole active audible video.
   * Strictly silences/pauses all other videos BEFORE starting the new one.
   */
  public activate(
    id: string,
    opts?: { autoplay?: boolean; muted?: boolean; onBlocked?: () => void }
  ): void {
    const nextMuted = typeof opts?.muted === 'boolean' ? opts.muted : this.isMuted;
    this.isMuted = nextMuted;

    // STEP 1: Hard silence & pause every other video FIRST
    this.stopAllExcept(id);
    this.activeId = id;

    // STEP 2: Configure & start the single active video
    const el = this.elements.get(id);
    if (!el) return;

    try {
      el.muted = nextMuted;
      el.volume = nextMuted ? 0 : 1;

      if (opts?.autoplay !== false && !document.hidden) {
        const playPromise = el.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {
            // Browser blocked unmuted autoplay (no user gesture yet).
            // Retry muted so video never stalls silently, and notify caller.
            if (this.activeId !== id) return;
            if (!el.muted) {
              el.muted = true;
              el.volume = 0;
              el.play().catch(() => {});
              opts?.onBlocked?.();
            }
          });
        }
      }
    } catch {
      // Ignore transient playback errors
    }
  }

  public setMuted(muted: boolean): void {
    this.isMuted = muted;

    // Always keep non-active videos completely silent
    this.stopAllExcept(this.activeId);

    if (this.activeId) {
      const el = this.elements.get(this.activeId);
      if (el) {
        el.muted = muted;
        el.volume = muted ? 0 : 1;
      }
    }
  }

  public getMuted(): boolean {
    return this.isMuted;
  }

  public getActiveId(): string | null {
    return this.activeId;
  }

  public togglePlayPause(id: string): boolean {
    const el = this.elements.get(id);
    if (!el) return false;
    if (el.paused) {
      this.activate(id, { autoplay: true, muted: this.isMuted });
      return true;
    }
    el.pause();
    return false;
  }
}

export const audioManager = new CentralAudioManager();
