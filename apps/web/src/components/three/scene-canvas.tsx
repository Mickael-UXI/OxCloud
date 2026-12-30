'use client';

import { type PointerEvent, useEffect, useRef, useState } from 'react';
import { music } from '@/lib/music/player';
import { clamp01 } from './scene-math';
import type { SceneVariant, StackScene } from './stack-scene';

const INTRO_SECONDS = 2.2;
const MAX_PIXEL_RATIO = 2;
const DENSE_FROM_WIDTH = 768;
/** How fast values approach their targets, per second. */
const EASING = 6;
const DRAG_TURN = 0.008;
const SPIN_FRICTION = 2.5;

/**
 * Hosts the 3D scene. The renderer is only downloaded when the canvas comes into
 * view, it stops drawing out of sight, and with reduced motion it paints one frame.
 * Without WebGL the brand art takes its place.
 */
export function SceneCanvas({
  variant = 'stack',
  className = '',
  controls = false,
}: {
  variant?: SceneVariant;
  className?: string;
  /** Offers opening the layers by button, click and scroll, and spinning by drag. */
  controls?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [open, setOpen] = useState(false);
  const wanted = useRef(false);
  const drag = useRef({ active: false, x: 0, moved: 0, velocity: 0 });

  useEffect(() => {
    wanted.current = open;
  }, [open]);

  useEffect(() => {
    const element = host.current;
    const surface = canvas.current;
    if (!element || !surface) return;

    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let scene: StackScene | null = null;
    let loading = false;
    let disposed = false;
    let visible = false;
    let frame = 0;
    let startedAt = 0;
    let lastAt = 0;
    let spread = 0;
    let spin = 0;
    const pointer = { x: 0, y: 0, targetX: 0, targetY: 0 };

    const draw = (now: number) => {
      if (!scene) return;
      startedAt ||= now;
      const elapsed = Math.min(0.1, lastAt ? (now - lastAt) / 1000 : 0);
      lastAt = now;
      const time = (now - startedAt) / 1000;
      const blend = 1 - Math.exp(-EASING * elapsed);
      pointer.x += (pointer.targetX - pointer.x) * blend;
      pointer.y += (pointer.targetY - pointer.y) * blend;
      // Scrolling the scene away pulls the layers apart.
      const scrolled = controls ? clamp01(-element.getBoundingClientRect().top / element.clientHeight) : 0;
      const target = Math.max(wanted.current ? 1 : 0, scrolled);
      spread += (target - spread) * blend;
      if (!drag.current.active) {
        spin += drag.current.velocity * elapsed;
        drag.current.velocity *= Math.exp(-SPIN_FRICTION * elapsed);
      }
      scene.render({
        time: still ? 1.2 : time,
        intro: still ? 1 : clamp01(time / INTRO_SECONDS),
        spread: still ? Number(wanted.current) : spread,
        spin: spin + drag.current.moved * DRAG_TURN,
        pointerX: pointer.x,
        pointerY: pointer.y,
        level: music.level(),
      });
    };

    const loop = (now: number) => {
      draw(now);
      if (visible && !still && !document.hidden) frame = requestAnimationFrame(loop);
    };
    const resume = () => {
      cancelAnimationFrame(frame);
      lastAt = 0;
      if (scene && visible) frame = requestAnimationFrame(loop);
    };

    const fit = () => {
      if (!scene || element.clientWidth === 0) return;
      const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
      scene.resize(element.clientWidth, element.clientHeight, ratio);
      resume();
    };

    const load = async () => {
      if (loading) return;
      loading = true;
      try {
        const { createStackScene } = await import('./stack-scene');
        const created = await createStackScene(surface, {
          variant,
          markUrl: '/brand/mark.png',
          dense: window.innerWidth >= DENSE_FROM_WIDTH,
        });
        if (disposed) return created.dispose();
        scene = created;
        fit();
        setState('ready');
      } catch (error) {
        console.warn('3D indisponível neste navegador.', error);
        if (!disposed) setState('failed');
      }
    };

    const seen = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      if (!visible) return;
      if (scene) resume();
      else void load();
    });
    seen.observe(element);
    const resized = new ResizeObserver(fit);
    resized.observe(element);

    const track = (event: globalThis.PointerEvent) => {
      pointer.targetX = (event.clientX / window.innerWidth) * 2 - 1;
      pointer.targetY = (event.clientY / window.innerHeight) * 2 - 1;
    };
    if (!still) window.addEventListener('pointermove', track, { passive: true });
    // With reduced motion nothing loops, so a change of layers needs its own repaint.
    const repaint = () => still && requestAnimationFrame(draw);
    element.addEventListener('oxc-repaint', repaint);
    document.addEventListener('visibilitychange', resume);
    const lost = (event: Event) => {
      event.preventDefault();
      setState('failed');
    };
    surface.addEventListener('webglcontextlost', lost);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      seen.disconnect();
      resized.disconnect();
      window.removeEventListener('pointermove', track);
      element.removeEventListener('oxc-repaint', repaint);
      document.removeEventListener('visibilitychange', resume);
      surface.removeEventListener('webglcontextlost', lost);
      scene?.dispose();
    };
  }, [variant, controls]);

  const toggle = () => {
    wanted.current = !wanted.current;
    setOpen(wanted.current);
    music.whoosh();
    host.current?.dispatchEvent(new Event('oxc-repaint'));
  };

  const press = (event: PointerEvent<HTMLDivElement>) => {
    drag.current = { active: true, x: event.clientX, moved: drag.current.moved, velocity: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.dataset.from = String(event.clientX);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current.active) return;
    const step = event.clientX - drag.current.x;
    drag.current.x = event.clientX;
    drag.current.moved += step;
    drag.current.velocity = step * DRAG_TURN * 60;
  };
  const release = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current.active) return;
    drag.current.active = false;
    // A press that did not travel is a click, which opens the stack.
    if (Math.abs(event.clientX - Number(event.currentTarget.dataset.from)) < 6) toggle();
  };

  return (
    <div className={`scene-3d ${className}`} data-scene={state}>
      <div
        ref={host}
        className="scene-stage"
        {...(controls ? { onPointerDown: press, onPointerMove: move, onPointerUp: release } : {})}
        data-draggable={controls}
      >
        {state === 'failed' ? (
          // biome-ignore lint/performance/noImgElement: static brand art
          <img src="/brand/hero-dark.webp" alt="" className="stack-art h-full w-full object-contain" />
        ) : null}
        <canvas
          ref={canvas}
          aria-hidden
          className="absolute inset-0 h-full w-full"
          hidden={state === 'failed'}
        />
      </div>
      {controls && state === 'ready' ? (
        <button type="button" className="scene-control" aria-pressed={open} onClick={toggle}>
          Abrir camadas
        </button>
      ) : null}
    </div>
  );
}
