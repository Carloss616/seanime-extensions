// The ctx.dom traps this handles are listed in CLAUDE.md "DOM injection onto
// seanime pages". It runs in the single $ui.register runtime, so callbacks may
// close over plugin state. Call arm() from your own ctx.screen.onNavigate (SPA
// navigation doesn't fire onMainTabReady) and ctx.screen.loadCurrent() once.
import { domAttr } from "../_utils/dom-read";

// Exactly one marker with the desired sig, else rebuild: an
// innerHTML.includes(sig) guard would let a raced duplicate stick forever.
export function decideDecoration(
  existingSigs: string[],
  desiredSig: string,
): "skip" | "rebuild" {
  return existingSigs.length === 1 && existingSigs[0] === desiredSig
    ? "skip"
    : "rebuild";
}

export interface DecorateOptions {
  marker: string;
  // One per logical target: a mediaId, or "bar" for a singleton.
  lockKey: string;
  // For "nothing to show", still render a hidden node with an empty-state sig
  // so the target isn't reprocessed. A function resolves after the lock is
  // taken, so concurrent passes read fresh state.
  sig: string | (() => string | Promise<string>);
  // The observed container, when the node is a sibling of an anchor inside it.
  scope?: $ui.DOMElement;
  // Must also place the node (el.append / anchor.after).
  render: (node: $ui.DOMElement) => void | Promise<void>;
}

export interface DomDecorator {
  observe(
    selector: string,
    cb: (els: $ui.DOMElement[]) => void,
    opts?: $ui.DOMQueryElementOptions,
  ): void;
  pass(fn: () => void | Promise<void>): void;
  // Call from a ctx.effect on the state your decorations read.
  refresh(): void;
  arm(): void;
  decorate(el: $ui.DOMElement, opts: DecorateOptions): Promise<void>;
  start(): void;
}

export function createDomDecorator(ctx: $ui.Context): DomDecorator {
  const locks = new Set<string>();
  // Keeps the LATEST (el, opts) per lock: a virtualized grid can remount a
  // card mid-decorate, and the re-run must hit the live element, not the
  // detached one.
  const dirty = new Map<string, { el: $ui.DOMElement; o: DecorateOptions }>();
  const observers: {
    selector: string;
    cb: (els: $ui.DOMElement[]) => void;
    opts?: $ui.DOMQueryElementOptions;
  }[] = [];
  const passes: Array<() => void | Promise<void>> = [];
  let stops: Array<() => void> = [];

  function observe(
    selector: string,
    cb: (els: $ui.DOMElement[]) => void,
    opts?: $ui.DOMQueryElementOptions,
  ): void {
    observers.push({ selector, cb, opts });
  }

  function pass(fn: () => void | Promise<void>): void {
    passes.push(fn);
  }

  function refresh(): void {
    for (const p of passes) void p();
  }

  function arm(): void {
    for (const s of stops) {
      try {
        s();
      } catch {
        /* already stopped */
      }
    }
    stops = [];
    for (const { selector, cb, opts } of observers) {
      const [stop] = ctx.dom.observe(selector, cb, opts);
      stops.push(stop);
    }
    refresh();
  }

  async function decorate(
    el: $ui.DOMElement,
    o: DecorateOptions,
  ): Promise<void> {
    const lk = `${o.marker}:${o.lockKey}`;
    if (locks.has(lk)) {
      dirty.set(lk, { el, o });
      return;
    }
    locks.add(lk);
    try {
      const desiredSig = typeof o.sig === "function" ? await o.sig() : o.sig;
      const scope = o.scope ?? el;
      const sigAttr = `data-${o.marker}-sig`;
      let existing: $ui.DOMElement[] = [];
      try {
        existing = (await scope.query(`[data-${o.marker}]`)) ?? [];
      } catch {
        existing = [];
      }
      const sigs: string[] = [];
      for (const x of existing) {
        const sig = (await domAttr(x, sigAttr)) ?? "";
        sigs.push(sig);
      }
      if (decideDecoration(sigs, desiredSig) === "skip") return;
      for (const x of existing) {
        try {
          x.remove();
        } catch {
          /* already gone */
        }
      }
      const node = await ctx.dom.createElement("div");
      node.setAttribute(`data-${o.marker}`, "1");
      node.setAttribute(sigAttr, desiredSig);
      await o.render(node);
    } catch {
      /* injection failed for this target — the next pass retries */
    } finally {
      locks.delete(lk);
      const pending = dirty.get(lk);
      if (pending) {
        dirty.delete(lk);
        void decorate(pending.el, pending.o);
      }
    }
  }

  // No arm() here: from register it would write state on register's goroutine
  // while seanime renders on another, corrupting the VM. onNavigate arms.
  function start(): void {
    ctx.dom.onMainTabReady(arm);
    ctx.dom.onReady(arm);
  }

  return { observe, pass, refresh, arm, decorate, start };
}
