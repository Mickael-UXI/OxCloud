'use client';

import { useEffect, useRef } from 'react';

const CELL = 56;
const STAR_DENSITY = 1 / 9000;
const RIPPLE_SPEED = 0.55;
const RIPPLE_WIDTH = 90;
const RIPPLE_REACH = 700;
const COMET_EVERY_MS = 6500;
const COMET_LIFE_MS = 1100;
const VIOLET = '157, 110, 255';

interface Star {
  x: number;
  y: number;
  radius: number;
  phase: number;
  speed: number;
}

/**
 * Stars over a grid of cells. Cells light up under the pointer and a click sends
 * a wave through them. It stops drawing when hidden or when motion is reduced.
 */
export function NightSky({ className = '' }: { className?: string }) {
  const reference = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = reference.current;
    const context = canvas?.getContext('2d');
    const host = canvas?.parentElement;
    if (!canvas || !context || !host) return;

    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let width = 0;
    let height = 0;
    let stars: Star[] = [];
    let pointer: { x: number; y: number } | null = null;
    let ripples: { x: number; y: number; at: number }[] = [];
    let frame = 0;
    let visible = true;

    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      stars = Array.from({ length: Math.round(width * height * STAR_DENSITY) }, () => ({
        x: Math.random() * width,
        y: Math.random() * height * 0.85,
        radius: Math.random() * 1.2 + 0.3,
        phase: Math.random() * Math.PI * 2,
        speed: Math.random() * 1.6 + 0.4,
      }));
    };

    const draw = (now: number) => {
      context.clearRect(0, 0, width, height);
      ripples = ripples.filter((ripple) => (now - ripple.at) * RIPPLE_SPEED < RIPPLE_REACH);

      const offset = (width % CELL) / 2;
      context.lineWidth = 1;
      for (let x = offset - CELL; x < width; x += CELL) {
        for (let y = 0; y < height; y += CELL) {
          const centerX = x + CELL / 2;
          const centerY = y + CELL / 2;
          // The grid fades toward the horizon so the clouds stay clean.
          const fade = Math.max(0, 1 - y / (height * 0.78));
          if (fade === 0) continue;
          let glow = 0;
          if (pointer) {
            glow = Math.max(0, 1 - Math.hypot(pointer.x - centerX, pointer.y - centerY) / 170) * 0.32;
          }
          for (const ripple of ripples) {
            const edge = (now - ripple.at) * RIPPLE_SPEED;
            const gap = Math.abs(Math.hypot(ripple.x - centerX, ripple.y - centerY) - edge);
            if (gap < RIPPLE_WIDTH) glow += (1 - gap / RIPPLE_WIDTH) * (1 - edge / RIPPLE_REACH) * 0.55;
          }
          if (glow > 0.01) {
            context.fillStyle = `rgba(${VIOLET}, ${glow * fade})`;
            context.fillRect(x + 1, y + 1, CELL - 1, CELL - 1);
          }
          context.strokeStyle = `rgba(${VIOLET}, ${0.09 * fade})`;
          context.strokeRect(x + 0.5, y + 0.5, CELL, CELL);
        }
      }

      for (const star of stars) {
        const alpha = still ? 0.55 : 0.35 + 0.55 * Math.abs(Math.sin((now / 1000) * star.speed + star.phase));
        context.fillStyle = `rgba(235, 226, 255, ${alpha})`;
        context.beginPath();
        context.arc(star.x, star.y, star.radius, 0, Math.PI * 2);
        context.fill();
      }

      if (!still) {
        const cycle = now % COMET_EVERY_MS;
        if (cycle < COMET_LIFE_MS) {
          const progress = cycle / COMET_LIFE_MS;
          const seed = Math.floor(now / COMET_EVERY_MS);
          const startX = ((seed * 397) % 100) * 0.01 * width;
          const x = startX + progress * 320;
          const y = 40 + ((seed * 131) % 100) * 0.01 * height * 0.3 + progress * 130;
          const trail = context.createLinearGradient(x - 110, y - 45, x, y);
          trail.addColorStop(0, `rgba(${VIOLET}, 0)`);
          trail.addColorStop(1, `rgba(255, 255, 255, ${Math.sin(progress * Math.PI)})`);
          context.strokeStyle = trail;
          context.lineWidth = 2;
          context.beginPath();
          context.moveTo(x - 110, y - 45);
          context.lineTo(x, y);
          context.stroke();
        }
      }
    };

    const loop = (now: number) => {
      draw(now);
      if (visible && !still) frame = requestAnimationFrame(loop);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(loop);
    };

    const local = (event: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const move = (event: PointerEvent) => {
      pointer = local(event);
    };
    const leave = () => {
      pointer = null;
    };
    const press = (event: PointerEvent) => {
      if (still || (event.target as Element).closest('a, button, input, select')) return;
      ripples.push({ ...local(event), at: performance.now() });
    };

    const resized = new ResizeObserver(() => {
      resize();
      start();
    });
    resized.observe(canvas);
    const seen = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      if (visible) start();
    });
    seen.observe(canvas);
    host.addEventListener('pointermove', move);
    host.addEventListener('pointerleave', leave);
    host.addEventListener('pointerdown', press);

    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      seen.disconnect();
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerleave', leave);
      host.removeEventListener('pointerdown', press);
    };
  }, []);

  return <canvas ref={reference} aria-hidden className={`absolute inset-0 h-full w-full ${className}`} />;
}
