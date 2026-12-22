import {
  readAppearanceModePreference,
  refreshTheme,
  setAppearanceModePreference,
} from "../../hooks/useTheme";
import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_MODEL, type DesktopCodeHostState } from "@tabs/contracts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import gsap from "gsap";

import { useCompleteOnboarding } from "../../onboarding/firstRun";
import { readNativeApi } from "../../nativeApi";
import { newCommandId, newProjectId, cn } from "../../lib/utils";
import { makeAppModelSelection } from "../../modelSelection";
import { basenameOfPath } from "../../vscode-icons";
import { readModelStateAtom } from "../../state/readModel";
import { updateClientSettings } from "../../state/settings";
import { afterStartupPaint } from "../../lib/afterStartupPaint";
import { useWindowControlsInset } from "../../hooks/useWindowControlsInset";
import { APP_VERSION } from "../../branding";
import { MOTION_EASE } from "../../lib/motion";
import { ScopedPortalContext } from "../../lib/scopedPortal";
import { useSurfaceMotionSettings } from "../../panelAnimations";
import { ClaudeAI, OpenRouterIcon, OpenAI, OpenCodeIcon } from "../Icons";
import {
  BRIGHT_WALLPAPERS,
  WALLPAPERS,
  getInitialWallpaper,
  saveWallpaperPreference,
} from "./wallpapers";
import { AppIconStep, AppearanceStep, type SetupProjectStatus } from "./PersonalizeSteps";
import { WelcomeOverview } from "./WelcomeOverview";
import { SetupHeader } from "./SetupHeader";
import { WallpaperGalleryModal } from "./WallpaperGalleryModal";

export interface WelcomeWizardProps {
  readonly onDone?: () => void;
}

const PROVIDERS = [
  {
    id: "codex",
    name: "Codex",
    icon: OpenAI,
    badge: "Official Daemon",
    tagline: "Autonomous multi-turn tool execution & structured diffs",
  },
  {
    id: "claude",
    name: "Claude",
    icon: ClaudeAI,
    badge: "Architectural Synthesis",
    tagline: "Deep thinking, MCP tools, and whole-codebase reasoning",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    icon: OpenRouterIcon,
    badge: "One API, many models",
    tagline: "Access models from multiple providers through one connection",
  },
  {
    id: "local",
    name: "Local Models",
    icon: OpenCodeIcon,
    badge: "Zero Egress",
    tagline: "100% private offline weights via Ollama or custom endpoints",
  },
] as const;

// ── Halftone Dissolve Overlay ─────────────────────────────────────────────────
// Transition effect that plays when the user clicks "Launch Tabs".
// Matches the halftone dot-matrix aesthetic of the wizard background:
//
// Phase 1 (0–500ms): The dot grid "activates" — dots brighten in a radial pulse
//   from the center, each dot's radius modulated by the background wave formula
//   plus an expanding radial envelope that races outward.
// Phase 2 (400–900ms): Concentric halftone rings ripple outward. Three
//   successive rings of enlarged dots expand like shock-waves through the field.
// Phase 3 (700–1350ms): Dots bloom to fill — dot radii grow until circles touch,
//   bleeding the screen to solid black one dot-cell at a time. The fill frontier
//   propagates from center to edges following an eased radial curve.
// Phase 4 (1100–1400ms): A brief full-black hold, then the overlay fades to
//   transparent (handled by CSS on the WelcomeWizard parent).
//
// Total duration: ~1.4 s  (same as the removed hyperspace warp)
// ─────────────────────────────────────────────────────────────────────────────
function HalftoneDissolveOverlay({ active }: { readonly active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let animId: number;
    let W = (canvas.width = window.innerWidth);
    let H = (canvas.height = window.innerHeight);

    const handleResize = () => {
      if (!canvas) return;
      W = canvas.width = window.innerWidth;
      H = canvas.height = window.innerHeight;
    };
    window.addEventListener("resize", handleResize);

    const GRID = 6; // must match AnimatedHalftoneCanvas GRID
    const cx = W / 2;
    const cy = H / 2;
    const maxDist = Math.sqrt(cx * cx + cy * cy); // corner distance

    const startTime = performance.now();

    const render = (now: number) => {
      const elapsed = now - startTime;
      const TOTAL = 1400; // ms

      W = canvas.width; // re-read in case of resize
      H = canvas.height;

      ctx.clearRect(0, 0, W, H);

      // ── Shared easing helpers ──────────────────────────────────────────
      const easeOutCubic = (x: number) => 1 - Math.pow(1 - x, 3);
      const easeInCubic = (x: number) => x * x * x;
      const easeInOutQuart = (x: number) =>
        x < 0.5 ? 8 * x * x * x * x : 1 - Math.pow(-2 * x + 2, 4) / 2;

      // ── Phase parameters ───────────────────────────────────────────────
      // P1: activation wave  0–600ms
      const p1t = Math.min(Math.max(elapsed, 0) / 600, 1);
      const p1 = easeOutCubic(p1t); // 0→1

      // P2: ring shockwaves  350–1050ms   (3 staggered rings)
      const ringTimings = [350, 520, 690] as const; // ms offsets
      const ringDuration = 580;

      // P3: bloom fill       650–1380ms
      const p3t = Math.min(Math.max(elapsed - 650, 0) / 730, 1);
      const p3 = easeInOutQuart(p3t); // 0→1

      // P4: blackout overlay 1100–1400ms
      const p4t = Math.min(Math.max(elapsed - 1100, 0) / 300, 1);
      const p4 = easeInCubic(p4t);

      // ── Calculate cols/rows ────────────────────────────────────────────
      const cols = Math.ceil(W / GRID) + 2;
      const rows = Math.ceil(H / GRID) + 2;

      // ── Phase 1 + 3: draw every dot ───────────────────────────────────
      // The dot radius at each cell is the SUM of:
      //   base_r  = small static radius (0.7)
      //   wave_r  = same 3-wave modulation as background (continuous feel)
      //   act_r   = P1 radial-activation glow (center-out brightness pulse)
      //   bloom_r = P3 fill bloom (dots expand to fill cells from center)
      //
      // Color transitions: dark dots → bright cyan dots → full black fill
      const t = now / 1000; // continuous time for wave sync

      // We batch all "dark" dots in one path and all "bright" dots in another.
      ctx.beginPath(); // dark halftone dots
      const darkDots: [number, number, number][] = []; // x, y, r

      for (let row = 0; row < rows; row++) {
        const y = (row - 1) * GRID + GRID / 2;
        for (let col = 0; col < cols; col++) {
          const x = (col - 1) * GRID + GRID / 2;

          const dx = x - cx;
          const dy = y - cy;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const normDist = dist / maxDist; // 0 (center) → 1 (corner)

          // Background wave (same formula as AnimatedHalftoneCanvas)
          const w1 = Math.sin(col * 0.22 + t * 1.3) * Math.sin(row * 0.16 + t * 0.88);
          const w2 = Math.sin(col * 0.09 - row * 0.08 + t * 0.72);
          const w3 = Math.cos((col + row) * 0.07 + t * 1.08) * 0.5;
          const wave = w1 * 0.55 + w2 * 0.3 + w3 * 0.15;

          // P1: activation envelope — a bright radial halo expands outward.
          //   activationFront: how far the wave has traveled (0→1 of maxDist).
          const activationFront = p1 * 1.3; // overshoots to ensure edges are reached
          const activationDist = Math.abs(normDist - activationFront * 0.9);
          const activation = Math.max(0, 1 - activationDist * 7) * p1;

          // P3: bloom — dots behind the fill-frontier grow to cover their cell.
          //   The bloom frontier propagates from center outward.
          const bloomFront = p3 * 1.15;
          const isBloomFilled = normDist < bloomFront; // inside frontier = full black
          const bloomEdgeDist = Math.abs(normDist - bloomFront);
          const isBloomEdge = bloomEdgeDist < 0.08 && !isBloomFilled; // crisp edge ring

          // Full bloom radius = GRID/2 * √2 ensures circles overlap (full coverage)
          const fullR = (GRID / 2) * 1.45;

          // base dot radius (wave-modulated, same as background)
          const baseR = Math.max(0.35, Math.min(2.05, 0.88 + wave * 0.72));

          if (isBloomFilled) {
            // Fully bloomed cell: draw a large black disc that covers the cell
            const bloomR = fullR * Math.min(p3 * 1.4, 1);
            darkDots.push([x, y, Math.max(baseR, bloomR)]);
          } else if (isBloomEdge) {
            // Edge ring: dots partially bloomed
            const edgeFrac = 1 - bloomEdgeDist / 0.08;
            const edgeR = baseR + (fullR - baseR) * edgeFrac * easeInCubic(p3);
            darkDots.push([x, y, edgeR]);
          } else if (activation > 0.05) {
            // Activated by P1 pulse: dot glows brighter (larger) temporarily
            const actR = baseR + activation * 1.4;
            darkDots.push([x, y, Math.min(actR, fullR * 0.7)]);
          } else {
            // Normal halftone dot
            darkDots.push([x, y, baseR]);
          }
        }
      }

      // ── Ring shockwaves (Phase 2) ──────────────────────────────────────
      // Three expanding rings of enlarged dots ripple outward. Each ring is a
      // narrow band: dots whose dist is near the ring radius get a size boost.
      const ringBoosts = new Float32Array(cols * rows);
      for (const ringStart of ringTimings) {
        const rt = Math.min(Math.max(elapsed - ringStart, 0) / ringDuration, 1);
        if (rt <= 0 || rt >= 1) continue;
        const ringRadius = easeOutCubic(rt) * maxDist * 1.1;
        const ringStrength = Math.sin(rt * Math.PI) * 2.2; // rises and falls

        for (let row = 0; row < rows; row++) {
          const y = (row - 1) * GRID + GRID / 2;
          for (let col = 0; col < cols; col++) {
            const x = (col - 1) * GRID + GRID / 2;
            const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
            const d = Math.abs(dist - ringRadius);
            const influence = Math.max(0, 1 - d / (GRID * 4));
            const idx = row * cols + col;
            ringBoosts[idx] = Math.max(ringBoosts[idx]!, influence * ringStrength);
          }
        }
      }

      // Apply ring boost to dot radii and batch-draw
      ctx.beginPath();
      for (let i = 0; i < darkDots.length; i++) {
        const dot = darkDots[i]!;
        const boost = ringBoosts[i] ?? 0;
        const r = Math.max(0.3, Math.min(dot[2] + boost, (GRID / 2) * 1.48));
        const x = dot[0]!;
        const y = dot[1]!;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fillStyle = "rgba(0, 0, 0, 0.92)";
      ctx.fill();

      // ── P1 Activation glow pass (screen-like bright cyan dots) ─────────
      // Draw a second "bright" layer on top of normal dots for activated cells.
      if (p1 > 0.02 && p3 < 0.85) {
        ctx.beginPath();
        const glowAlpha = p1 * (1 - p3 * 1.2);
        for (let row = 0; row < rows; row++) {
          const y = (row - 1) * GRID + GRID / 2;
          for (let col = 0; col < cols; col++) {
            const x = (col - 1) * GRID + GRID / 2;
            const dx = x - cx;
            const dy = y - cy;
            const dist = Math.sqrt(dx * dx + dy * dy);
            const normDist = dist / maxDist;

            const activationFront = p1 * 1.3;
            const activationDist = Math.abs(normDist - activationFront * 0.9);
            const activation = Math.max(0, 1 - activationDist * 7) * p1;

            if (activation < 0.05) continue;
            const r = 0.7 + activation * 1.3;
            ctx.moveTo(x + r, y);
            ctx.arc(x, y, r, 0, Math.PI * 2);
          }
        }
        // Cyan-tinted glow dots rendered with additive-style high alpha
        ctx.fillStyle = `rgba(100, 220, 255, ${Math.min(glowAlpha * 0.7, 0.65)})`;
        ctx.fill();
      }

      // ── P4: Full blackout ──────────────────────────────────────────────
      if (p4 > 0) {
        ctx.fillStyle = `rgba(0, 0, 0, ${p4})`;
        ctx.fillRect(0, 0, W, H);
      }

      if (elapsed < TOTAL) {
        animId = requestAnimationFrame(render);
      }
    };

    animId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener("resize", handleResize);
    };
  }, [active]);

  if (!active) return null;

  return <canvas ref={canvasRef} className="fixed inset-0 z-50 pointer-events-none" />;
}

// ── Animated Halftone Canvas ────────────────────────────────────────────────
// A dual-canvas overlay that recreates the screen-printed halftone dot matrix
// from the reference image, then brings it to life with:
//   • Traveling 2D sine-wave interference → dots breathe / ripple as a field
//   • Diagonal scan sweeps (cyan/white) that illuminate the dot grid periodically
//   • Data-column streams: bright dots rain down random columns (Matrix-style)
//   • Neural spark clusters: cyan/violet/amber glows that appear and fade
// Two canvases are stacked: dark dots on "multiply", glows on "screen",
// so the halftone darkens proportionally while sparks add pure luminance.
// ────────────────────────────────────────────────────────────────────────────
interface AnimatedHalftoneProps {
  readonly isLaunching: boolean;
  readonly isSkipping: boolean;
  readonly reducedMotion: boolean;
}

function AnimatedHalftoneCanvas({ isLaunching, isSkipping, reducedMotion }: AnimatedHalftoneProps) {
  const dotRef = useRef<HTMLCanvasElement | null>(null);
  const glowRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const dotCanvas = dotRef.current;
    const glowCanvas = glowRef.current;
    if (!dotCanvas || !glowCanvas || isLaunching || isSkipping) return;
    const dc = dotCanvas.getContext("2d");
    const gc = glowCanvas.getContext("2d");
    if (!dc || !gc) return;

    // Dot spacing and frame rate trade a little density for smoothness on modest GPUs.
    // Windows and Linux rasterize this 50k-dot path on the CPU path far more often than macOS.
    const modest =
      /Win|Linux/i.test(navigator.platform) || (navigator.hardwareConcurrency ?? 8) <= 4;
    const GRID = modest ? 9 : 6; // px between dot centers
    const FRAME_MS = modest ? 1000 / 24 : 1000 / 40;
    let W = window.innerWidth;
    let H = window.innerHeight;

    // ── State types ──────────────────────────────────────────────────────────
    interface Spark {
      cx: number;
      cy: number;
      life: number;
      maxLife: number;
      r: number; // radius in dot-grid units
      hue: number;
    }
    interface DataStream {
      col: number;
      head: number; // fractional row of stream head
      speed: number; // rows/second
      length: number; // trail dot count
      hue: number;
    }

    const sparks: Spark[] = [];
    const streams: DataStream[] = [];
    let nextSpark = performance.now() + 500;
    let nextStream = performance.now() + 1400;
    let scanPos = -0.2;
    let scanActive = false;
    let nextScan = performance.now() + 4500;

    let last = performance.now();
    let animId = 0;

    const SPARK_HUES = [195, 258, 145, 38] as const; // cyan, violet, green, amber
    const STREAM_HUES = [195, 258, 145] as const;

    const render = (now: number) => {
      if (document.hidden) return;
      if (!reducedMotion) animId = requestAnimationFrame(render);
      if (now - last < FRAME_MS - 1) return;
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      const t = now / 1000;

      dc.clearRect(0, 0, W, H);
      gc.clearRect(0, 0, W, H);

      const cols = Math.ceil(W / GRID);
      const rows = Math.ceil(H / GRID);

      // ── Spawn / age sparks ───────────────────────────────────────────────
      if (now > nextSpark && sparks.length < 55) {
        sparks.push({
          cx: Math.floor(Math.random() * cols),
          cy: Math.floor(Math.random() * rows),
          life: 0,
          maxLife: 0.8 + Math.random() * 1.4,
          r: 2 + Math.random() * 6,
          hue: SPARK_HUES[Math.floor(Math.random() * SPARK_HUES.length)]!,
        });
        nextSpark = now + 160 + Math.random() * 500;
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        sparks[i]!.life += dt;
        if (sparks[i]!.life >= sparks[i]!.maxLife) sparks.splice(i, 1);
      }

      // ── Spawn / age data streams ─────────────────────────────────────────
      if (now > nextStream && streams.length < 10) {
        streams.push({
          col: Math.floor(Math.random() * cols),
          head: 0,
          speed: 20 + Math.random() * 38,
          length: 10 + Math.floor(Math.random() * 18),
          hue: STREAM_HUES[Math.floor(Math.random() * STREAM_HUES.length)]!,
        });
        nextStream = now + 500 + Math.random() * 1000;
      }
      for (let i = streams.length - 1; i >= 0; i--) {
        streams[i]!.head += streams[i]!.speed * dt;
        if (streams[i]!.head - streams[i]!.length > rows) streams.splice(i, 1);
      }

      // ── Spawn / advance diagonal scan ───────────────────────────────────
      if (!scanActive && now > nextScan) {
        scanActive = true;
        scanPos = -0.15;
        nextScan = now + 6000 + Math.random() * 7000;
      }
      if (scanActive) {
        scanPos += dt * 0.44;
        if (scanPos > 1.25) scanActive = false;
      }

      // ── DOT CANVAS (mix-blend: multiply) — dark halftone grid ────────────
      // All dots drawn in a SINGLE beginPath call for GPU-batch efficiency.
      dc.beginPath();
      for (let row = 0; row < rows; row++) {
        const y = row * GRID + GRID / 2;
        for (let col = 0; col < cols; col++) {
          const x = col * GRID + GRID / 2;

          // 3-wave interference → flowing liquid-matrix ripple.
          // Two waves travel in perpendicular directions; a third moves diagonally.
          const w1 = Math.sin(col * 0.22 + t * 1.3) * Math.sin(row * 0.16 + t * 0.88);
          const w2 = Math.sin(col * 0.09 - row * 0.08 + t * 0.72);
          const w3 = Math.cos((col + row) * 0.07 + t * 1.08) * 0.5;
          const wave = w1 * 0.55 + w2 * 0.3 + w3 * 0.15; // ≈ –1..1

          const r = Math.max(0.35, Math.min(2.05, 0.88 + wave * 0.72));
          dc.moveTo(x + r, y);
          dc.arc(x, y, r, 0, Math.PI * 2);
        }
      }
      dc.fillStyle = "rgba(0, 0, 0, 0.60)";
      dc.fill();

      // ── GLOW CANVAS (mix-blend: screen) — luminance effects ─────────────

      // Diagonal scan sweep: a narrow bright band that crosses the grid.
      if (scanActive) {
        const diagLen = W + H;
        const bandCenter = scanPos * diagLen;
        const band = 160; // px half-width of the lit band
        // The "diagonal" direction is top-left → bottom-right (45°).
        // We approximate this as a gradient from (bandCenter-band, 0) to (bandCenter, H).
        const gx0 = bandCenter - H - band;
        const gx1 = bandCenter - H + band;
        const scanGrd = gc.createLinearGradient(gx0, H, gx1, 0);
        scanGrd.addColorStop(0, "rgba(160, 230, 255, 0)");
        scanGrd.addColorStop(0.3, "rgba(160, 230, 255, 0)");
        scanGrd.addColorStop(0.5, "rgba(210, 248, 255, 0.20)");
        scanGrd.addColorStop(0.7, "rgba(160, 230, 255, 0)");
        scanGrd.addColorStop(1, "rgba(160, 230, 255, 0)");
        gc.fillStyle = scanGrd;
        gc.fillRect(0, 0, W, H);
      }

      // Data streams — bright dots rain down random columns.
      for (const st of streams) {
        const headRow = Math.floor(st.head);

        // Trail dots (batched)
        gc.beginPath();
        for (let di = 1; di < st.length; di++) {
          const row = headRow - di;
          if (row < 0 || row >= rows) continue;
          const trailFrac = Math.pow(1 - di / st.length, 1.6);
          const dotR = Math.max(0.4, 1.3 * trailFrac);
          const x = st.col * GRID + GRID / 2;
          const y = row * GRID + GRID / 2;
          gc.moveTo(x + dotR, y);
          gc.arc(x, y, dotR, 0, Math.PI * 2);
        }
        gc.fillStyle = `hsla(${st.hue}, 90%, 75%, 0.72)`;
        gc.fill();

        // Head dot — extra bright (separate draw)
        if (headRow >= 0 && headRow < rows) {
          const x = st.col * GRID + GRID / 2;
          const y = headRow * GRID + GRID / 2;
          gc.fillStyle = `hsla(${st.hue}, 100%, 96%, 0.98)`;
          gc.beginPath();
          gc.arc(x, y, 2.1, 0, Math.PI * 2);
          gc.fill();
        }
      }

      // Neural sparks — clustered glowing dot explosions.
      for (const sp of sparks) {
        const prog = sp.life / sp.maxLife;
        const alpha = Math.sin(prog * Math.PI); // rises and falls
        const cx = sp.cx * GRID + GRID / 2;
        const cy = sp.cy * GRID + GRID / 2;
        const glowR = sp.r * GRID + GRID * 1.5;

        // Soft ambient halo
        const grd = gc.createRadialGradient(cx, cy, 0, cx, cy, glowR);
        grd.addColorStop(0, `hsla(${sp.hue}, 95%, 78%, ${alpha * 0.55})`);
        grd.addColorStop(0.5, `hsla(${sp.hue}, 90%, 60%, ${alpha * 0.18})`);
        grd.addColorStop(1, `hsla(${sp.hue}, 90%, 50%, 0)`);
        gc.fillStyle = grd;
        gc.beginPath();
        gc.arc(cx, cy, glowR, 0, Math.PI * 2);
        gc.fill();

        // Core bright dots within the spark cluster
        const coreR = sp.r * 0.65;
        const intR = Math.ceil(coreR);
        gc.beginPath();
        for (let dy = -intR; dy <= intR; dy++) {
          for (let dx = -intR; dx <= intR; dx++) {
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > coreR) continue;
            const col = sp.cx + dx;
            const row = sp.cy + dy;
            if (col < 0 || col >= cols || row < 0 || row >= rows) continue;
            const x = col * GRID + GRID / 2;
            const y = row * GRID + GRID / 2;
            const dotR = Math.max(0.5, 1.7 * (1 - dist / (coreR + 0.01)));
            gc.moveTo(x + dotR, y);
            gc.arc(x, y, dotR, 0, Math.PI * 2);
          }
        }
        gc.fillStyle = `hsla(${sp.hue}, 100%, 92%, ${alpha * 0.92})`;
        gc.fill();
      }
    };

    // Coalesce resize bursts. A still frame needs repainting after a canvas
    // resize, but it doesn't need an animation loop to detect that change.
    const refresh = () => {
      cancelAnimationFrame(animId);
      if (document.hidden) return;
      animId = requestAnimationFrame((now) => {
        W = dotCanvas.width = glowCanvas.width = window.innerWidth;
        H = dotCanvas.height = glowCanvas.height = window.innerHeight;
        last = now - FRAME_MS;
        render(now);
      });
    };
    refresh();
    window.addEventListener("resize", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener("resize", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [isLaunching, isSkipping, reducedMotion]);

  const fadeClass = cn(
    "pointer-events-none fixed inset-0 z-2 transition-opacity duration-1000",
    (isLaunching || isSkipping) && "opacity-0",
  );

  return (
    <>
      {/* Dark halftone dot grid — multiply blend darkens the wallpaper proportionally */}
      <canvas ref={dotRef} className={fadeClass} style={{ mixBlendMode: "multiply" }} />
      {/* Neural glow effects — screen blend adds pure luminance (sparks/scan) */}
      <canvas ref={glowRef} className={fadeClass} style={{ mixBlendMode: "screen" }} />
    </>
  );
}

export function WelcomeWizard({ onDone }: WelcomeWizardProps) {
  const completeOnboarding = useCompleteOnboarding();
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<string>("codex");
  const [selectedWallpaper, setSelectedWallpaper] = useState<string>(() => {
    return getInitialWallpaper().url;
  });
  const [isGalleryOpen, setIsGalleryOpen] = useState(false);
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);
  const [isMusicPlaying, setIsMusicPlaying] = useState(true);
  const [isLaunching, setIsLaunching] = useState(false);
  const [isSkipping, setIsSkipping] = useState(false);
  const [codeHostState, setCodeHostState] = useState<DesktopCodeHostState | null>(null);
  const [isCheckingCodeHost, setIsCheckingCodeHost] = useState(false);
  const [showBuildGuide, setShowBuildGuide] = useState(false);
  const [copiedCommand, setCopiedCommand] = useState(false);
  const [projectStatus, setProjectStatus] = useState<SetupProjectStatus>({ kind: "idle" });
  const motion = useSurfaceMotionSettings();
  const setupTitlebar = useWindowControlsInset(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const slideRefs = useRef<Array<HTMLDivElement | null>>([]);
  const shownStepRef = useRef<number | null>(null);

  // Setup flow: 0 = showcase prototype, 1 = choose app icon, 2 = choose appearance
  const [setupStep, setSetupStep] = useState<0 | 1 | 2>(0);
  const [selectedAppIcon, setSelectedAppIcon] = useState<"dark" | "light" | "system">(() => {
    try {
      const stored = localStorage.getItem("tabs:settings");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (
          parsed.desktopIconTheme === "dark" ||
          parsed.desktopIconTheme === "light" ||
          parsed.desktopIconTheme === "system"
        ) {
          return parsed.desktopIconTheme;
        }
      }
    } catch {}
    return "system";
  });
  const [selectedAppearance, setSelectedAppearance] = useState<"system" | "dark" | "light">(() => {
    try {
      return readAppearanceModePreference();
    } catch {
      return "system";
    }
  });
  const [systemPrefersDark, setSystemPrefersDark] = useState(() =>
    typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : true,
  );

  const readModel = useAtomValue(readModelStateAtom);
  const projects = readModel.projects;

  // Web Audio Lo-Fi Ambient Synthesizer (Zero dependencies, runs natively)
  const audioCtxRef = useRef<AudioContext | null>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const chordTimerRef = useRef<number | null>(null);
  const musicGenerationRef = useRef(0);

  const stopMusic = useCallback(() => {
    if (chordTimerRef.current) {
      window.clearTimeout(chordTimerRef.current);
      chordTimerRef.current = null;
    }
    if (masterGainRef.current && audioCtxRef.current) {
      try {
        masterGainRef.current.gain.cancelScheduledValues(audioCtxRef.current.currentTime);
        masterGainRef.current.gain.linearRampToValueAtTime(
          0.0001,
          audioCtxRef.current.currentTime + 0.2,
        );
      } catch {}
    }
  }, []);

  const ensureAudioContext = useCallback(async () => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
        audioCtxRef.current = new AudioCtx();
      }
      if (audioCtxRef.current.state === "suspended") {
        await audioCtxRef.current.resume();
      }
      return audioCtxRef.current;
    } catch {
      return null;
    }
  }, []);

  const startMusic = useCallback(async () => {
    const generation = musicGenerationRef.current;
    try {
      const ctx = await ensureAudioContext();
      if (!ctx || generation !== musicGenerationRef.current) return;
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }

      if (generation !== musicGenerationRef.current) return;
      if (!masterGainRef.current) {
        const master = ctx.createGain();
        master.gain.setValueAtTime(0.35, ctx.currentTime);
        master.connect(ctx.destination);
        masterGainRef.current = master;
      } else {
        masterGainRef.current.gain.cancelScheduledValues(ctx.currentTime);
        masterGainRef.current.gain.setValueAtTime(0.35, ctx.currentTime);
      }

      // Authentic Lo-Fi Jazz 9th & 11th Spread Voicings with Deep Roots
      const chords: readonly (readonly number[])[] = [
        // Cmaj9: C2 (65Hz), G2 (98Hz), D3 (146Hz), E3 (164Hz), B3 (246Hz), D4 (293Hz)
        [65.41, 98.0, 146.83, 164.81, 246.94, 293.66],
        // Am9: A1 (55Hz), E2 (82Hz), C3 (130Hz), G3 (196Hz), B3 (246Hz), E4 (329Hz)
        [55.0, 82.41, 130.81, 196.0, 246.94, 329.63],
        // Fmaj9: F1 (43Hz), C2 (65Hz), A2 (110Hz), E3 (164Hz), G3 (196Hz), C4 (261Hz)
        [43.65, 65.41, 110.0, 164.81, 196.0, 261.63],
        // Em9: E1 (41Hz), B1 (61Hz), G2 (98Hz), D3 (146Hz), F#3 (185Hz), B3 (246Hz)
        [41.2, 61.74, 98.0, 146.83, 185.0, 246.94],
      ];

      if (chordTimerRef.current) {
        window.clearTimeout(chordTimerRef.current);
        chordTimerRef.current = null;
      }

      let chordIdx = 0;
      const scheduleNextChord = () => {
        if (!masterGainRef.current || !audioCtxRef.current) return;
        if (audioCtxRef.current.state === "suspended") {
          return;
        }
        const now = ctx.currentTime;
        const freqs = chords[chordIdx % chords.length] ?? chords[0]!;
        chordIdx++;

        // Warm tape low-pass filter with silky resonance
        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(1400, now);
        filter.frequency.exponentialRampToValueAtTime(2200, now + 1.2);
        filter.frequency.exponentialRampToValueAtTime(1200, now + 4.5);
        filter.Q.setValueAtTime(1.1, now);
        filter.connect(masterGainRef.current);

        // Analog Tape Wow & Flutter LFO (subtle warm pitch drift)
        const lfo = ctx.createOscillator();
        const lfoGain = ctx.createGain();
        lfo.frequency.setValueAtTime(3.6, now);
        lfoGain.gain.setValueAtTime(1.6, now);
        lfo.connect(lfoGain);

        freqs.forEach((freq, idx) => {
          // Humanized keyboard strum stagger (30ms per note)
          const noteTime = now + idx * 0.03;

          // Main body oscillator (warm mellow sine for chord, triangle for sub-bass)
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = idx === 0 ? "triangle" : "sine";
          osc.frequency.setValueAtTime(freq, noteTime);
          lfoGain.connect(osc.frequency);

          // Rhodes Tine Harmonic (first octave bell chime with fast decay)
          const tine = ctx.createOscillator();
          const tineGain = ctx.createGain();
          tine.type = "triangle";
          tine.frequency.setValueAtTime(freq * 2, noteTime);

          const voiceGain = 0.24 / Math.sqrt(freqs.length);
          gain.gain.setValueAtTime(0.0001, noteTime);
          gain.gain.linearRampToValueAtTime(voiceGain, noteTime + 0.04);
          gain.gain.exponentialRampToValueAtTime(voiceGain * 0.45, noteTime + 2.0);
          gain.gain.exponentialRampToValueAtTime(0.0001, noteTime + 5.2);

          tineGain.gain.setValueAtTime(0.0001, noteTime);
          tineGain.gain.linearRampToValueAtTime(voiceGain * 0.22, noteTime + 0.02);
          tineGain.gain.exponentialRampToValueAtTime(0.0001, noteTime + 0.45);

          // Stereo soundstage spread if supported
          let targetNode: AudioNode = filter;
          if (typeof ctx.createStereoPanner === "function") {
            const panner = ctx.createStereoPanner();
            const panVal = (idx / (freqs.length - 1) - 0.5) * 0.6;
            panner.pan.setValueAtTime(panVal, noteTime);
            panner.connect(filter);
            targetNode = panner;
          }

          osc.connect(gain);
          gain.connect(targetNode);
          tine.connect(tineGain);
          tineGain.connect(targetNode);

          osc.start(noteTime);
          osc.stop(noteTime + 5.3);
          tine.start(noteTime);
          tine.stop(noteTime + 0.5);
        });

        lfo.start(now);
        lfo.stop(now + 5.5);

        chordTimerRef.current = window.setTimeout(scheduleNextChord, 4800);
      };

      scheduleNextChord();
    } catch {
      // Audio autoplay policy
    }
  }, [ensureAudioContext]);

  useEffect(() => {
    // Audio device initialization can block the renderer; let the workspace paint first.
    const cancel = isMusicPlaying ? afterStartupPaint(() => void startMusic()) : () => {};
    if (!isMusicPlaying) stopMusic();
    return () => {
      musicGenerationRef.current += 1;
      cancel();
      stopMusic();
    };
  }, [isMusicPlaying, startMusic, stopMusic]);

  // Tactile click sound
  const playClick = useCallback(async () => {
    try {
      const ctx = await ensureAudioContext();
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(540, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(270, ctx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.08);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.08);
    } catch {}
  }, [ensureAudioContext]);

  const toggleMusic = useCallback(async () => {
    void playClick();
    if (isMusicPlaying) {
      setIsMusicPlaying(false);
      stopMusic();
    } else {
      const ctx = await ensureAudioContext();
      if (ctx && ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }
      setIsMusicPlaying(true);
      void startMusic();
    }
  }, [isMusicPlaying, playClick, ensureAudioContext, startMusic, stopMusic]);

  // Unlock Audio on User Gesture (Solves Chromium/Electron autoplay lock)
  useEffect(() => {
    const handleGesture = async () => {
      const ctx = await ensureAudioContext();
      if (ctx && ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }
      if (isMusicPlaying) {
        void startMusic();
      }
    };
    window.addEventListener("pointerdown", handleGesture);
    window.addEventListener("click", handleGesture);
    window.addEventListener("keydown", handleGesture);
    return () => {
      window.removeEventListener("pointerdown", handleGesture);
      window.removeEventListener("click", handleGesture);
      window.removeEventListener("keydown", handleGesture);
    };
  }, [isMusicPlaying, ensureAudioContext, startMusic]);

  const handleAppIconSelect = useCallback(
    (iconId: "dark" | "system" | "light") => {
      setSelectedAppIcon(iconId);
      updateClientSettings((current) => ({
        ...current,
        desktopIconTheme: iconId,
      }));

      const isCurrentThemeDark =
        selectedAppearance === "dark" || (selectedAppearance === "system" && systemPrefersDark);

      const effectiveTheme: "dark" | "light" =
        iconId === "system" ? (isCurrentThemeDark ? "dark" : "light") : iconId;

      void window.desktopBridge?.setIconTheme?.(effectiveTheme).catch(() => undefined);
      void playClick();
    },
    [playClick, selectedAppearance, systemPrefersDark],
  );

  const handleAppearanceSelect = useCallback(
    (mode: "system" | "dark" | "light") => {
      setSelectedAppearance(mode);
      try {
        setAppearanceModePreference(mode);
      } catch {}

      // If app icon is set to "system", dynamically sync dock icon to match newly chosen theme
      if (selectedAppIcon === "system") {
        const isDark = mode === "dark" || (mode === "system" && systemPrefersDark);
        const effective = isDark ? "dark" : "light";
        void window.desktopBridge?.setIconTheme?.(effective).catch(() => undefined);
      }

      void playClick();
    },
    [playClick, selectedAppIcon, systemPrefersDark],
  );

  // Listen to OS appearance changes when using system appearance or system icon
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = (e: MediaQueryListEvent) => {
      setSystemPrefersDark(e.matches);
      if (selectedAppearance === "system") {
        document.documentElement.classList.toggle("dark", e.matches);
      }
      if (selectedAppIcon === "system") {
        const isDark =
          selectedAppearance === "dark" ? true : selectedAppearance === "light" ? false : e.matches;
        void window.desktopBridge?.setIconTheme?.(isDark ? "dark" : "light").catch(() => undefined);
      }
    };
    media.addEventListener("change", handler);
    return () => media.removeEventListener("change", handler);
  }, [selectedAppearance, selectedAppIcon]);

  // Poll embedded Code-OSS readiness
  const checkCodeHost = useCallback(async () => {
    setIsCheckingCodeHost(true);
    try {
      if (window.desktopBridge?.getCodeHostState) {
        const state = await window.desktopBridge.getCodeHostState();
        setCodeHostState(state);
      } else {
        setCodeHostState({
          available: false,
          mode: "external",
          entry: null,
          reason: "Running in external host mode",
        });
      }
    } catch (e) {
      setCodeHostState({
        available: false,
        mode: "external",
        entry: null,
        reason: String(e),
      });
    } finally {
      setIsCheckingCodeHost(false);
    }
  }, []);

  useEffect(() => {
    void checkCodeHost();
  }, [checkCodeHost]);

  const handleCopyBuild = useCallback(() => {
    navigator.clipboard?.writeText("cd ../tabs-code-oss && npm install && npm run compile");
    setCopiedCommand(true);
    setTimeout(() => setCopiedCommand(false), 2000);
  }, []);

  const handlePickFolder = useCallback(async () => {
    void playClick();
    const api = readNativeApi();
    let folder: string | null = null;
    if (api?.dialogs?.pickFolder) {
      folder = await api.dialogs.pickFolder();
    } else if (window.desktopBridge?.pickFolder) {
      folder = await window.desktopBridge.pickFolder();
    }
    if (folder) {
      setSelectedFolder(folder);
    }
  }, [playClick]);

  const handleAddProject = useCallback(async () => {
    void playClick();
    const api = readNativeApi();
    if (!api) {
      setProjectStatus({
        kind: "error",
        message: "Folder picking is only available in the desktop app. You can add one later.",
      });
      return;
    }
    let cwd: string | null = null;
    try {
      cwd = await api.dialogs.pickFolder();
    } catch {
      setProjectStatus({ kind: "error", message: "Couldn't open the folder picker. Try again." });
      return;
    }
    if (!cwd) return;
    const name = basenameOfPath(cwd);
    if (projects.some((project) => project.cwd === cwd)) {
      setProjectStatus({ kind: "exists", name });
      return;
    }
    setProjectStatus({ kind: "adding" });
    try {
      await api.orchestration.dispatchCommand({
        type: "project.create",
        commandId: newCommandId(),
        projectId: newProjectId(),
        title: name,
        workspaceRoot: cwd,
        defaultModelSelection: makeAppModelSelection("codex", DEFAULT_MODEL),
        createdAt: new Date().toISOString(),
      });
      setProjectStatus({ kind: "added", name });
    } catch (err) {
      console.warn("[Onboarding] Failed to create project", err);
      setProjectStatus({ kind: "error", message: `Couldn't add ${name}. Pick another folder.` });
    }
  }, [playClick, projects]);

  // Cinematic Sci-Fi Hyperspace Jump & Celestial Launch Chime
  const playLaunchChime = useCallback(() => {
    if (!audioCtxRef.current) return;
    try {
      const ctx = audioCtxRef.current;
      const now = ctx.currentTime;

      // 1. Dual cinematic sub-bass dive / warp implosion (160Hz -> 36Hz and 80Hz -> 24Hz)
      const subOsc1 = ctx.createOscillator();
      const subOsc2 = ctx.createOscillator();
      const subGain = ctx.createGain();
      subOsc1.type = "sine";
      subOsc2.type = "triangle";
      subOsc1.frequency.setValueAtTime(160, now);
      subOsc1.frequency.exponentialRampToValueAtTime(36, now + 1.15);
      subOsc2.frequency.setValueAtTime(80, now);
      subOsc2.frequency.exponentialRampToValueAtTime(24, now + 1.15);
      subGain.gain.setValueAtTime(0.0001, now);
      subGain.gain.linearRampToValueAtTime(0.2, now + 0.08);
      subGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.25);
      subOsc1.connect(subGain);
      subOsc2.connect(subGain);
      subGain.connect(ctx.destination);
      subOsc1.start(now);
      subOsc2.start(now);
      subOsc1.stop(now + 1.3);
      subOsc2.stop(now + 1.3);

      // 2. Hyperspace resonant energy riser (240Hz -> 3600Hz sweep)
      const riserOsc = ctx.createOscillator();
      const riserFilter = ctx.createBiquadFilter();
      const riserGain = ctx.createGain();
      riserOsc.type = "sawtooth";
      riserFilter.type = "bandpass";
      riserFilter.Q.setValueAtTime(6.2, now);
      riserFilter.frequency.setValueAtTime(240, now);
      riserFilter.frequency.exponentialRampToValueAtTime(3600, now + 1.0);
      riserGain.gain.setValueAtTime(0.0001, now);
      riserGain.gain.linearRampToValueAtTime(0.05, now + 0.32);
      riserGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.18);
      riserOsc.connect(riserFilter);
      riserFilter.connect(riserGain);
      riserGain.connect(ctx.destination);
      riserOsc.start(now);
      riserOsc.stop(now + 1.22);

      // 3. Atmospheric lightspeed whoosh (filtered noise burst)
      const bufferSize = Math.floor(ctx.sampleRate * 1.25);
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const output = noiseBuffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        output[i] = Math.random() * 2 - 1;
      }
      const whiteNoise = ctx.createBufferSource();
      whiteNoise.buffer = noiseBuffer;
      const noiseFilter = ctx.createBiquadFilter();
      noiseFilter.type = "lowpass";
      noiseFilter.frequency.setValueAtTime(350, now);
      noiseFilter.frequency.exponentialRampToValueAtTime(4800, now + 0.72);
      noiseFilter.frequency.exponentialRampToValueAtTime(800, now + 1.15);
      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.0001, now);
      noiseGain.gain.linearRampToValueAtTime(0.055, now + 0.25);
      noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.2);
      whiteNoise.connect(noiseFilter);
      noiseFilter.connect(noiseGain);
      noiseGain.connect(ctx.destination);
      whiteNoise.start(now);
      whiteNoise.stop(now + 1.25);

      // 4. Sparkling pentatonic celestial bell arpeggio with stereo spatial sweep
      const notes = [523.25, 659.25, 783.99, 987.77, 1046.5];
      const panPositions = [-0.55, -0.25, 0.0, 0.25, 0.55];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + 0.15 + idx * 0.09);
        gain.gain.setValueAtTime(0.0001, now + 0.15 + idx * 0.09);
        gain.gain.linearRampToValueAtTime(0.065, now + 0.15 + idx * 0.09 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.15 + idx * 0.09 + 0.95);

        const destination = ctx.destination;
        const ctxWithPanner = ctx as unknown as { createStereoPanner?: () => StereoPannerNode };
        if (typeof ctxWithPanner.createStereoPanner === "function") {
          const panner = ctxWithPanner.createStereoPanner();
          panner.pan.setValueAtTime(panPositions[idx] ?? 0, now + 0.15 + idx * 0.09);
          osc.connect(gain);
          gain.connect(panner);
          panner.connect(destination);
        } else {
          osc.connect(gain);
          gain.connect(destination);
        }
        osc.start(now + 0.15 + idx * 0.09);
        osc.stop(now + 0.15 + idx * 0.09 + 1.05);
      });
    } catch {}
  }, []);

  // Soft & Elegant Acoustic Glide Exit Chime for "Skip setup"
  const playSkipChime = useCallback(() => {
    if (!audioCtxRef.current) return;
    try {
      const ctx = audioCtxRef.current;
      const now = ctx.currentTime;
      // Gentle pentatonic glide (E5 -> G#5 -> B5 -> E6) with warm analog envelope
      const freqs = [659.25, 830.61, 987.77, 1318.51];
      freqs.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.06);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.06);
        gain.gain.linearRampToValueAtTime(0.055 / (idx + 1), now + idx * 0.06 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.06 + 0.48);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.06);
        osc.stop(now + idx * 0.06 + 0.52);
      });
    } catch {}
  }, []);

  const handleFinish = useCallback(async () => {
    stopMusic();
    if (selectedFolder) {
      const api = readNativeApi();
      if (api) {
        const projectId = newProjectId();
        const title =
          selectedFolder.split(/[/\\]/).findLast((s) => s.trim().length > 0) ?? selectedFolder;
        await api.orchestration
          .dispatchCommand({
            type: "project.create",
            commandId: newCommandId(),
            projectId,
            title,
            workspaceRoot: selectedFolder,
            defaultModelSelection: null,
            createdAt: new Date().toISOString(),
          })
          .catch((err) => {
            console.warn("[Onboarding] Failed to auto-create project", err);
          });
      }
    }

    try {
      setAppearanceModePreference(selectedAppearance);
      refreshTheme();
    } catch {}

    updateClientSettings((current) => ({
      ...current,
      desktopIconTheme: selectedAppIcon,
      aiProvider: selectedProvider
        ? (selectedProvider as typeof current.aiProvider)
        : current.aiProvider,
    }));

    await completeOnboarding();
    onDone?.();
  }, [
    completeOnboarding,
    onDone,
    selectedAppearance,
    selectedAppIcon,
    selectedFolder,
    selectedProvider,
    stopMusic,
  ]);

  const triggerLaunch = useCallback(() => {
    if (isLaunching) return;
    setIsGalleryOpen(false);
    setIsLaunching(true);
    playLaunchChime();
    stopMusic();
    setTimeout(
      () => {
        void handleFinish();
      },
      motion.reducedMotion ? 0 : 1350,
    );
  }, [isLaunching, playLaunchChime, stopMusic, handleFinish, motion.reducedMotion]);

  const handleSkip = useCallback(() => {
    if (isLaunching || isSkipping) return;
    setIsGalleryOpen(false);
    setIsSkipping(true);
    playSkipChime();
    stopMusic();
    void completeOnboarding();
    setTimeout(
      () => {
        onDone?.();
      },
      motion.reducedMotion ? 0 : 550,
    );
  }, [
    isLaunching,
    isSkipping,
    playSkipChime,
    stopMusic,
    completeOnboarding,
    onDone,
    motion.reducedMotion,
  ]);

  // Step changes slide the track and fade the steps; the first paint just sets the state.
  useLayoutEffect(() => {
    const track = trackRef.current;
    const slides = slideRefs.current.filter((slide): slide is HTMLDivElement => slide !== null);
    if (!track) return;
    const animate = motion.active && shownStepRef.current !== null;
    const previous = shownStepRef.current;
    shownStepRef.current = setupStep;
    if (previous !== null && previous !== setupStep) {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      const heading = slides[setupStep]?.querySelector("h2");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
    }
    gsap.killTweensOf([track, ...slides]);
    const rest = () => {
      gsap.set(track, { xPercent: -setupStep * 100 });
      slides.forEach((slide, index) => gsap.set(slide, { opacity: index === setupStep ? 1 : 0 }));
    };
    if (!animate || previous === setupStep) {
      rest();
      return;
    }
    gsap.to(track, {
      xPercent: -setupStep * 100,
      duration: motion.seconds(1),
      ease: MOTION_EASE.settle,
    });
    slides.forEach((slide, index) => {
      gsap.to(slide, {
        opacity: index === setupStep ? 1 : 0,
        duration: motion.seconds(0.7),
        ease: index === setupStep ? MOTION_EASE.enter : MOTION_EASE.exit,
      });
    });
    return () => gsap.killTweensOf([track, ...slides]);
  }, [setupStep, motion.active, motion.seconds]);

  const currentProviderMeta = PROVIDERS.find((p) => p.id === selectedProvider) ?? PROVIDERS[0];
  const CurrentProviderIcon = currentProviderMeta.icon;

  const isSystemDark = systemPrefersDark;

  const resolvedThemeVariant: "dark" | "light" =
    selectedAppearance === "light"
      ? "light"
      : selectedAppearance === "dark"
        ? "dark"
        : isSystemDark
          ? "dark"
          : "light";

  const effectiveAppIconVariant: "dark" | "light" =
    selectedAppIcon === "system" ? resolvedThemeVariant : selectedAppIcon;

  const currentLogoSrc =
    effectiveAppIconVariant === "light"
      ? "/onboarding/app-icon-light.png"
      : "/onboarding/app-icon-dark.png";

  return (
    <div
      ref={setPortalContainer}
      className="setup-typography relative flex h-dvh min-h-0 w-full min-w-0 flex-col overflow-hidden bg-black text-white select-none antialiased"
      style={
        {
          "--setup-caption-bottom": `${setupTitlebar.style.minHeight ?? 0}px`,
        } as CSSProperties
      }
    >
      {/* Fullscreen Hyperspace Warp Speed Canvas Transition */}
      <HalftoneDissolveOverlay active={isLaunching && !motion.reducedMotion} />

      {/* Full Visual Wallpaper Gallery Modal — bright/light scenes only for wizard */}
      <ScopedPortalContext.Provider value={portalContainer ?? undefined}>
        <WallpaperGalleryModal
          setupTypography
          isOpen={isGalleryOpen}
          activeWallpaperUrl={selectedWallpaper}
          wallpapers={BRIGHT_WALLPAPERS}
          onSelectWallpaper={(wp) => {
            setSelectedWallpaper(wp.url);
            saveWallpaperPreference(wp.url);
          }}
          onClose={() => setIsGalleryOpen(false)}
          onPlaySound={() => {
            void playClick();
          }}
        />
      </ScopedPortalContext.Provider>

      {/* Hand-Painted Anime Background Wallpaper */}
      <div
        className={cn(
          "pointer-events-none fixed inset-0 z-0 bg-cover bg-center transition duration-700 ease-out will-change-transform",
          isLaunching &&
            "scale-110 blur-md brightness-125 duration-[1350ms] [transition-timing-function:cubic-bezier(0.16,1,0.3,1)]",
          isSkipping && "scale-[0.98] opacity-0 blur-sm duration-500 ease-out",
          !isLaunching && !isSkipping && "opacity-100",
        )}
        style={{
          backgroundImage: `url(${selectedWallpaper})`,
        }}
      />

      {/* Cinematic Neutral Vignette & Depth Mask (Pure neutral black shadows, zero artificial color tints) */}
      <div
        className={cn(
          "pointer-events-none fixed inset-0 z-1 transition-opacity duration-1000",
          (isLaunching || isSkipping) && "opacity-0",
        )}
        style={{
          background: `
            radial-gradient(circle at 50% 40%, transparent 35%, rgba(0, 0, 0, 0.65) 100%),
            linear-gradient(to bottom, rgba(0, 0, 0, 0.45) 0%, transparent 35%, rgba(0, 0, 0, 0.78) 100%)
          `,
        }}
      />

      {/* ── Animated Halftone Canvas ─────────────────────────────────────────
          Dual-canvas animated halftone: dark wave-modulated dot grid
          (multiply) + neural sparks, data streams, and scan sweeps (screen).
      ────────────────────────────────────────────────────────────────────── */}
      <AnimatedHalftoneCanvas
        isLaunching={isLaunching}
        isSkipping={isSkipping}
        reducedMotion={motion.reducedMotion}
      />

      <SetupHeader
        logoSrc={currentLogoSrc}
        musicPlaying={isMusicPlaying}
        disabled={isLaunching || isSkipping}
        onToggleMusic={toggleMusic}
        onWallpaper={() => setIsGalleryOpen(true)}
        onSkip={handleSkip}
        className={cn(
          isLaunching && "-translate-y-16 opacity-0 pointer-events-none",
          isSkipping && "-translate-y-10 opacity-0 pointer-events-none",
        )}
      />

      {/* Keep caption controls pinned. Only the current step determines the
          height of this scroll area, even while a taller step slides away. */}
      <div
        ref={scrollRef}
        data-slot="setup-scroll"
        className="relative z-10 flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain"
      >
        {/* Main: Card carousel — card 0 = welcome, card 1 = icon, card 2 = theme */}
        <main
          className={cn(
            "relative z-10 flex w-full grow shrink-0 flex-col justify-center py-2 transition duration-1000 ease-[cubic-bezier(0.16,1,0.3,1)]",
            isLaunching && "scale-[1.12] -translate-y-12 blur-[6px] opacity-0 pointer-events-none",
            isSkipping &&
              "scale-[0.96] translate-y-8 opacity-0 blur-[4px] pointer-events-none duration-500 ease-out",
          )}
        >
          {/* Horizontal Sliding Carousel Track: Spans full width so clipping boundaries are at the screen edges, never near the cards */}
          <div className="relative w-full overflow-clip py-10 -my-8">
            <div
              ref={trackRef}
              className="flex w-full items-center will-change-transform [&>[inert]]:h-0"
            >
              {/* ── SLIDE 0: Welcome overview ── */}
              <div
                ref={(node) => {
                  slideRefs.current[0] = node;
                }}
                inert={setupStep !== 0 ? true : undefined}
                aria-hidden={setupStep !== 0}
                className={cn(
                  "w-full shrink-0 flex items-center justify-center px-4 sm:px-6",
                  setupStep === 0 ? "pointer-events-auto" : "pointer-events-none",
                )}
              >
                <WelcomeOverview
                  onNext={() => {
                    setSetupStep(1);
                    void playClick();
                  }}
                />
              </div>

              {/* ── SLIDE 1: App Icon Picker ── */}
              <div
                ref={(node) => {
                  slideRefs.current[1] = node;
                }}
                inert={setupStep !== 1 ? true : undefined}
                aria-hidden={setupStep !== 1}
                className={cn(
                  "w-full shrink-0 flex items-center justify-center px-4 sm:px-6",
                  setupStep === 1 ? "pointer-events-auto" : "pointer-events-none",
                )}
              >
                <AppIconStep
                  selected={selectedAppIcon}
                  onSelect={handleAppIconSelect}
                  onBack={() => {
                    setSetupStep(0);
                    void playClick();
                  }}
                  onNext={() => {
                    setSetupStep(2);
                    void playClick();
                  }}
                />
              </div>

              {/* ── SLIDE 2: Appearance Picker ── */}
              <div
                ref={(node) => {
                  slideRefs.current[2] = node;
                }}
                inert={setupStep !== 2 ? true : undefined}
                aria-hidden={setupStep !== 2}
                className={cn(
                  "w-full shrink-0 flex items-center justify-center px-4 sm:px-6",
                  setupStep === 2 ? "pointer-events-auto" : "pointer-events-none",
                )}
              >
                <AppearanceStep
                  selected={selectedAppearance}
                  resolvedMode={resolvedThemeVariant}
                  onSelect={handleAppearanceSelect}
                  onBack={() => {
                    setSetupStep(1);
                    void playClick();
                  }}
                  onLaunch={triggerLaunch}
                  launching={isLaunching}
                  onAddProject={handleAddProject}
                  projectStatus={projectStatus}
                />
              </div>
            </div>
          </div>
        </main>

        {/* Subtle Footer with Diagnostics */}
        <footer
          className={cn(
            "relative z-10 mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-6 py-4 sm:px-8 text-xs text-white/90 transition duration-500 ease-in-out",
            isLaunching && "translate-y-8 opacity-0 pointer-events-none",
            isSkipping && "translate-y-6 opacity-0 pointer-events-none",
          )}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>You can re-open this setup anytime in Settings.</span>
            {isCheckingCodeHost && !codeHostState && (
              <span role="status">Checking the editor...</span>
            )}
            {codeHostState && !codeHostState.available && (
              <span role="status" className="inline-flex items-center gap-2">
                The built-in editor isn't built on this machine yet.
                <button
                  type="button"
                  aria-expanded={showBuildGuide}
                  onClick={() => setShowBuildGuide((b) => !b)}
                  className="rounded-small px-1 text-white underline underline-offset-2 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white"
                >
                  Code-OSS build guide
                </button>
              </span>
            )}
          </div>

          {showBuildGuide && (
            <div className="fixed bottom-14 left-1/2 -translate-x-1/2 z-50 rounded-2xl border border-white/20 bg-black/90 p-4 backdrop-blur-2xl shadow-2xl text-xs max-w-lg space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-white">Local Code-OSS Compilation</span>
                <button
                  type="button"
                  onClick={() => setShowBuildGuide(false)}
                  className="text-white/90 hover:text-white"
                >
                  Close
                </button>
              </div>
              <div className="rounded-lg bg-white/10 p-2 font-mono text-[11px] text-white flex items-center justify-between">
                <span>cd ../tabs-code-oss && npm install && npm run compile</span>
                <button
                  type="button"
                  onClick={handleCopyBuild}
                  className="shrink-0 text-white/90 underline underline-offset-2 hover:text-white"
                >
                  {copiedCommand ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          )}

          <span>Tabs IDE Public Beta • v{APP_VERSION}</span>
        </footer>
      </div>
    </div>
  );
}
