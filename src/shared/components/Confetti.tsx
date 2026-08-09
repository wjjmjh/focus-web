import { useEffect, useRef } from "react";
import { useUiStore } from "../../store/uiStore";

const COLORS = ["#4f46e5", "#f59e0b", "#10b981", "#ef4444", "#3b82f6", "#ec4899"];

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  rotation: number;
  spin: number;
}

/**
 * Small self-contained confetti burst. Runs ~1.2s, never blocks input
 * (pointer-events: none) and is skipped entirely under reduced motion
 * or when celebrations are disabled in settings (checked by the caller
 * bumping the nonce).
 */
export function Confetti() {
  const nonce = useUiStore((s) => s.celebrationNonce);
  const strength = useUiStore((s) => s.celebrationStrength);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (nonce === 0) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const count = strength === "strong" ? 140 : 70;
    const particles: Particle[] = Array.from({ length: count }, () => ({
      x: canvas.width / 2 + (Math.random() - 0.5) * canvas.width * 0.3,
      y: canvas.height * 0.35,
      vx: (Math.random() - 0.5) * 14,
      vy: -6 - Math.random() * 9,
      size: 5 + Math.random() * 5,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
      rotation: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 0.3,
    }));

    const started = performance.now();
    let frame = 0;
    const tick = (t: number) => {
      const elapsed = t - started;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (elapsed > 1200) return;
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.35;
        p.rotation += p.spin;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.globalAlpha = Math.max(0, 1 - elapsed / 1200);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
        ctx.restore();
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [nonce, strength]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none fixed inset-0 z-[60]"
      style={{ width: "100vw", height: "100vh" }}
    />
  );
}
