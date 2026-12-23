import React, { useLayoutEffect, useRef } from 'react';

const plain = (node: React.ReactNode): string | null => {
  const parts = React.Children.toArray(node);
  return parts.every((p) => typeof p === 'string' || typeof p === 'number') ? parts.join('') : null;
};

/** A heading whose letters rise into place one after another. Screen readers get the plain text. */
export const Wave: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const text = plain(children);
  if (!text) return <>{children}</>;
  let n = 0;
  return (
    <span key={text}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="wave">
        {text.split(' ').map((word, w) => (
          <React.Fragment key={w}>
            {w > 0 && ' '}
            <span>{[...word].map((ch, i) => <i key={i} style={{ '--n': Math.min(n++, 40) } as React.CSSProperties}>{ch}</i>)}</span>
          </React.Fragment>
        ))}
      </span>
    </span>
  );
};

// One piece of text, not ten elements: a page can hold dozens of these.
const DIGITS = '0\n1\n2\n3\n4\n5\n6\n7\n8\n9';

/** A number whose digits roll like an odometer, on arrival and whenever the value changes. */
export const Roll: React.FC<{ value: string | number }> = ({ value }) => {
  const text = String(value);
  return (
    <span>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="roll">
        {[...text].map((ch, i) => {
          // Keyed from the right, so a new leading digit doesn't restart the others.
          const key = text.length - i;
          return /\d/.test(ch) ? (
            <span key={key} className="roll-d"><em>{ch}</em><span style={{ '--d': Number(ch), '--n': i } as React.CSSProperties}>{DIGITS}</span></span>
          ) : <span key={key}>{ch === ' ' ? '\u00a0' : ch}</span>;
        })}
      </span>
    </span>
  );
};

/** One bubble that slides to whichever link or button is current. Menus add a small notch that trails behind it. */
export const SlideNav: React.FC<{ className: string; label: string; watch: string; as?: 'nav' | 'div'; notch?: boolean; children: React.ReactNode }> = ({ className, label, watch, as: Tag = 'nav', notch, children }) => {
  const box = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return undefined;
    const place = () => {
      const to = root.querySelector<HTMLElement>('[aria-current="page"], [aria-pressed="true"]');
      const bubble = root.querySelector<HTMLElement>(':scope > .bubble')!;
      const mark = root.querySelector<HTMLElement>(':scope > .notch');
      bubble.dataset.on = String(Boolean(to));
      if (mark) mark.dataset.on = String(Boolean(to));
      if (!to) return;
      Object.assign(bubble.style, { transform: `translate(${to.offsetLeft}px, ${to.offsetTop}px)`, width: `${to.offsetWidth}px`, height: `${to.offsetHeight}px` });
      if (mark) mark.style.transform = root.offsetWidth > root.offsetHeight ? `translateX(${to.offsetLeft + to.offsetWidth / 2}px)` : `translateY(${to.offsetTop + to.offsetHeight / 2}px)`;
    };
    place();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(place);
    ro.observe(root);
    return () => ro.disconnect();
  }, [watch]);
  return (
    <Tag ref={box as React.Ref<never>} role={Tag === 'div' ? 'group' : undefined} className={`slide-nav ${className}`} aria-label={label}>
      <b className="bubble" aria-hidden="true" />
      {notch && <b className="notch" aria-hidden="true" />}
      {children}
    </Tag>
  );
};

/** Icons swell as the pointer nears and nudge their neighbours aside, like a dock. Only the drawing moves, never the click target. */
export const Dock: React.FC<{ className: string; across?: boolean; children: React.ReactNode }> = ({ className, across, children }) => {
  const box = useRef<HTMLDivElement | null>(null);
  const items = useRef<Array<{ icon: SVGElement | null; middle: number; last: string }>>([]);
  const frame = useRef(0);
  // Positions are read once on the way in, and drawing happens at most once a frame.
  const measure = () => {
    items.current = [...(box.current?.querySelectorAll<HTMLElement>(':is(.rail-group, .tabs) > :is(a, button)') ?? [])].map((el) => {
      const r = el.getBoundingClientRect();
      return { icon: el.querySelector<SVGElement>(':scope > svg'), middle: across ? r.left + r.width / 2 : r.top + r.height / 2, last: '' };
    });
  };
  const settle = (at: number | null) => {
    window.cancelAnimationFrame(frame.current);
    frame.current = window.requestAnimationFrame(() => {
      // Labels make the top items wide, so there the effect reaches further.
      const reach = across ? 80 : 42;
      for (const item of items.current) {
        const d = at === null ? Infinity : (item.middle - at) / reach;
        const near = Number.isFinite(d) ? Math.exp(-(d ** 2)).toFixed(2) : '0';
        const push = Number.isFinite(d) ? `${(d * Math.exp(-((d / 1.43) ** 2)) * (across ? 4 : 7)).toFixed(1)}px` : '0px';
        // Icons the pointer isn't near haven't changed, so they are left alone.
        if (item.last === near + push) continue;
        item.last = near + push;
        item.icon?.style.setProperty('--near', near);
        item.icon?.style.setProperty(across ? '--push-x' : '--push', push);
      }
    });
  };
  const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (
    <div
      ref={box}
      className={className}
      onPointerEnter={measure}
      onPointerMove={(e) => {
        if (e.pointerType === 'mouse' && !calm()) settle(across ? e.clientX : e.clientY);
      }}
      onPointerLeave={() => settle(null)}
    >
      {children}
    </div>
  );
};

/** Leaves a fading copy of the old page behind while the new one arrives. */
export class Dissolve extends React.Component<{ className: string; on: string; children: React.ReactNode }> {
  box = React.createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(prev: { on: string }): HTMLElement | null {
    const el = this.box.current;
    if (prev.on === this.props.on || !el?.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
    const r = el.getBoundingClientRect();
    const ghost = el.cloneNode(true) as HTMLElement;
    ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    ghost.className = `${this.props.className} ghost`;
    ghost.inert = true;
    ghost.setAttribute('aria-hidden', 'true');
    Object.assign(ghost.style, { top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px` });
    return ghost;
  }

  componentDidUpdate(_: unknown, __: unknown, ghost: HTMLElement | null) {
    if (!ghost) return;
    document.querySelectorAll('.ghost').forEach((old) => old.remove());
    document.querySelector('.shell-main')?.append(ghost);
    const fade = ghost.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(0.985)' }], { duration: 220, easing: 'ease-out', fill: 'forwards' });
    fade.onfinish = () => ghost.remove();
    fade.oncancel = () => ghost.remove();
  }

  render() {
    return <div ref={this.box} className={this.props.className}>{this.props.children}</div>;
  }
}
