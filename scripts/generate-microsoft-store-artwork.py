#!/usr/bin/env python3
"""
Generate complete Microsoft Store listing artwork for Tabs IDE.

Outputs required Store Logos and Display Images:
  1. Poster Art: 720 × 1080 px and 1440 × 2160 px (2:3 vertical)
  2. Box Art: 1080 × 1080 px and 2160 × 2160 px (1:1 square)
  3. App Tile Icon: 300 × 300 px
  4. Store Icon: 150 × 150 px
  5. Store Icon: 71 × 71 px

Also outputs Dark Edition variants and Solid (full-bleed) icon variants.
Uses headless Chromium to render pixel-perfect typography, vector paths,
and high-resolution UI layouts.
"""

import base64
import os
import shutil
import subprocess
import sys
from PIL import Image

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUTPUT_DIR = os.path.join(REPO_ROOT, "tabs-app", "assets", "microsoft-store")
CHROME_BIN = os.path.expanduser(
    "~/Library/Caches/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell"
)

# Canonical SVG paths from Tabs IDE branding
SYMBOL_PATH_1 = "M 61 8 C 39 8 21 26 21 48 L 21 168 C 21 205 48 230 83 230 L 180 230 C 195 230 205 242 205 257 L 205 331 C 205 358 225 378 253 378 L 360 378 C 375 378 385 366 385 351 L 385 330 C 385 317 375 312 365 310 C 353 308 347 300 347 285 L 347 224 C 347 193 325 171 297 171 L 216 171 C 201 171 191 161 191 146 L 191 48 C 191 25 172 8 149 8 Z M 76.5 108 C 70.15 108 65 113.15 65 119.5 L 65 152.5 C 65 158.85 70.15 164 76.5 164 C 82.85 164 88 158.85 88 152.5 L 88 119.5 C 88 113.15 82.85 108 76.5 108 Z M 137.5 108 C 131.15 108 126 113.15 126 119.5 L 126 152.5 C 126 158.85 131.15 164 137.5 164 C 143.85 164 149 158.85 149 152.5 L 149 119.5 C 149 113.15 143.85 108 137.5 108 Z"
SYMBOL_PATH_2 = "M 60 251 L 185 251 L 185 318 C 185 353 165 379 132 379 L 26 379 C 12 379 2 367 2 354 L 2 306 C 2 275 26 251 60 251 Z"
WORDMARK_PATH = "M 0 1 H 94 V 17 H 60 V 80 H 38 V 17 H 0 Z M 82 80 L 118.5 1 H 150 L 185 80 H 160 L 152 62 H 112 L 103 80 Z M 120 48 H 144 L 132.5 19 Z M 192 1 H 248 C 274 1 284 11 284 24 C 284 35 279 41 269 44 C 283 46 289 55 289 65 C 289 78 279 80 252 80 H 192 Z M 212 17 V 34 H 249 C 258 34 261 31 261 26 C 261 20 256 17 249 17 Z M 212 47 V 65 H 251 C 261 65 265 62 265 56 C 265 50 261 47 251 47 Z M 384 26 H 362 V 22 C 362 17 356 15 346 15 H 328 C 314 15 310 18 310 23 C 310 29 317 31 330 33 L 355 37 C 379 40 386 48 386 62 C 386 76 373 81 349 81 H 324 C 300 81 290 75 290 57 H 313 C 313 64 318 66 330 66 H 348 C 362 66 365 63 365 58 C 365 52 358 50 345 48 L 320 44 C 298 41 291 34 291 23 C 291 7 304 0 330 0 H 350 C 372 0 384 6 384 21 Z"

def load_base64_fonts():
    fonts = {}
    font_files = [
        "OverusedGrotesk-Medium.woff2",
        "OverusedGrotesk-SemiBold.woff2",
        "OverusedGrotesk-Bold.woff2",
    ]
    for fn in font_files:
        p = os.path.join(REPO_ROOT, "docs/launch-film/assets/fonts", fn)
        with open(p, "rb") as f:
            fonts[fn] = base64.b64encode(f.read()).decode("utf-8")
    return fonts

def load_app_dark_b64():
    p = os.path.join(REPO_ROOT, "docs/launch-film/out/app-dark.png")
    with open(p, "rb") as f:
        return base64.b64encode(f.read()).decode("utf-8")

def render_html_to_png(html_content: str, output_png: str, width: int, height: int):
    tmp_html = f"/tmp/render_{width}x{height}_{os.path.basename(output_png)}.html"
    with open(tmp_html, "w", encoding="utf-8") as f:
        f.write(html_content)

    cmd = [
        CHROME_BIN,
        "--headless",
        f"--screenshot={output_png}",
        f"--window-size={width},{height}",
        "--hide-scrollbars",
        "--default-background-color=00000000",
        f"file://{tmp_html}",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Chrome headless failed to render {output_png}: {res.stderr}")

    if os.path.exists(tmp_html):
        os.remove(tmp_html)

    # Verify output with PIL
    im = Image.open(output_png)
    if im.size != (width, height):
        raise ValueError(f"Rendered image {output_png} has size {im.size}, expected ({width}, {height})")
    print(f"  [✓] Generated {os.path.basename(output_png)}: {im.size[0]}×{im.size[1]} ({im.mode})")

def build_poster_art_html(scale: float, fonts: dict, app_dark_b64: str, dark_mode: bool = False) -> str:
    w = int(720 * scale)
    h = int(1080 * scale)

    # Theme colors
    if dark_mode:
        bg_gradient = f"radial-gradient({int(1100*scale)}px {int(900*scale)}px at 50% 22%, #141824 0%, #0A0B10 65%, #050608 100%)"
        dot_color = "rgba(243, 239, 233, 0.06)"
        badge_border = "rgba(143, 224, 200, 0.35)"
        badge_bg = "rgba(143, 224, 200, 0.12)"
        badge_color = "#8FE0C8"
        cta_bg = "#0E2AF3"
        cta_color = "#F3EFE9"
    else:
        bg_gradient = f"radial-gradient({int(1100*scale)}px {int(900*scale)}px at 50% 22%, #2244ff 0%, #0E2AF3 58%, #071ba3 100%)"
        dot_color = "rgba(243, 239, 233, 0.08)"
        badge_border = "rgba(243, 239, 233, 0.35)"
        badge_bg = "rgba(243, 239, 233, 0.14)"
        badge_color = "#F3EFE9"
        cta_bg = "#F3EFE9"
        cta_color = "#0E2AF3"

    return f"""<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
@font-face {{
  font-family: "Overused";
  font-weight: 500;
  src: url("data:font/woff2;base64,{fonts['OverusedGrotesk-Medium.woff2']}") format("woff2");
}}
@font-face {{
  font-family: "Overused";
  font-weight: 600;
  src: url("data:font/woff2;base64,{fonts['OverusedGrotesk-SemiBold.woff2']}") format("woff2");
}}
@font-face {{
  font-family: "Overused";
  font-weight: 700;
  src: url("data:font/woff2;base64,{fonts['OverusedGrotesk-Bold.woff2']}") format("woff2");
}}

:root {{
  --ink: #0a0b10;
  --ivory: #f3efe9;
  --blue: #0e2af3;
  --accent: #8fe0c8;
}}

* {{ box-sizing: border-box; margin: 0; padding: 0; }}
html, body {{
  width: {w}px;
  height: {h}px;
  overflow: hidden;
  background: var(--blue);
  color: var(--ivory);
  font-family: "Overused", -apple-system, sans-serif;
  -webkit-font-smoothing: antialiased;
}}

.stage {{
  position: relative;
  width: {w}px;
  height: {h}px;
  background: {bg_gradient};
  overflow: hidden;
}}

.stage::before {{
  content: "";
  position: absolute;
  inset: 0;
  background-image: radial-gradient({dot_color} {1.5*scale}px, transparent {1.6*scale}px);
  background-size: {36*scale}px {36*scale}px;
  pointer-events: none;
}}

.header {{
  position: absolute;
  left: {52*scale}px;
  right: {52*scale}px;
  top: {48*scale}px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}}

.lockup {{
  display: flex;
  align-items: center;
  gap: {14*scale}px;
}}

.logo-word {{
  width: {248*scale}px;
  height: {52*scale}px;
  flex-shrink: 0;
}}

.badge-ide {{
  font-family: "Overused";
  font-weight: 700;
  font-size: {16*scale}px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  padding: {3*scale}px {9*scale}px;
  border-radius: {12*scale}px;
  background: {badge_bg};
  border: {1*scale}px solid {badge_border};
  color: {badge_color};
}}

.tag-windows {{
  font-family: "Overused";
  font-weight: 600;
  font-size: {12*scale}px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: rgba(243, 239, 233, 0.65);
}}

.headline-section {{
  position: absolute;
  left: {52*scale}px;
  right: {52*scale}px;
  top: {123*scale}px;
}}

.headline {{
  font-size: {40*scale}px;
  line-height: 1.1;
  font-weight: 600;
  color: var(--ivory);
  letter-spacing: -0.015em;
  margin-bottom: {12*scale}px;
}}

.subtext {{
  font-size: {17*scale}px;
  line-height: 1.35;
  font-weight: 500;
  color: rgba(243, 239, 233, 0.9);
  max-width: {580*scale}px;
  letter-spacing: -0.01em;
}}

.hero-window {{
  position: absolute;
  left: {48*scale}px;
  width: {624*scale}px;
  top: {276*scale}px;
  height: {560*scale}px;
  border-radius: {24*scale}px;
  background: #0C0D0F;
  border: {1.5*scale}px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 {40*scale}px {90*scale}px rgba(2, 7, 70, 0.7), 0 {14*scale}px {32*scale}px rgba(0, 0, 0, 0.45);
  overflow: hidden;
}}

.hero-window img {{
  position: absolute;
  left: {-2*scale}px;
  top: {-2*scale}px;
  width: {880*scale}px;
  display: block;
}}

.pills-row {{
  position: absolute;
  left: {48*scale}px;
  right: {48*scale}px;
  top: {864*scale}px;
  display: flex;
  gap: {9*scale}px;
  justify-content: center;
}}

.pill {{
  height: {36*scale}px;
  padding: 0 {15*scale}px;
  border-radius: {18*scale}px;
  background: rgba(243, 239, 233, 0.12);
  border: {1*scale}px solid rgba(243, 239, 233, 0.22);
  display: flex;
  align-items: center;
  gap: {7*scale}px;
  font-size: {13.5*scale}px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--ivory);
}}

.pill-dot {{
  width: {7*scale}px;
  height: {7*scale}px;
  border-radius: 50%;
  background: var(--accent);
}}

.footer-section {{
  position: absolute;
  left: {52*scale}px;
  right: {52*scale}px;
  bottom: {46*scale}px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}}

.cta-button {{
  height: {48*scale}px;
  padding: 0 {24*scale}px;
  border-radius: {24*scale}px;
  background: {cta_bg};
  color: {cta_color};
  font-size: {17*scale}px;
  font-weight: 700;
  letter-spacing: -0.01em;
  display: inline-flex;
  align-items: center;
  box-shadow: 0 {10*scale}px {25*scale}px rgba(2, 6, 60, 0.4);
}}

.meta-info {{
  text-align: right;
  font-size: {13.5*scale}px;
  font-weight: 500;
  color: rgba(243, 239, 233, 0.82);
  line-height: 1.4;
}}
</style>
</head>
<body>
<div class="stage">
  <div class="header">
    <div class="lockup">
      <svg class="logo-word" viewBox="0 0 386 81">
        <path fill="#F3EFE9" fill-rule="evenodd" d="{WORDMARK_PATH}"/>
      </svg>
      <span class="badge-ide">IDE</span>
    </div>
    <span class="tag-windows">Microsoft Store</span>
  </div>

  <div class="headline-section">
    <h1 class="headline">Every project. One window.</h1>
    <p class="subtext">Agents, editor, terminals, browser and Git. One tab per project.</p>
  </div>

  <div class="hero-window">
    <img src="data:image/png;base64,{app_dark_b64}" />
  </div>

  <div class="pills-row">
    <div class="pill"><span class="pill-dot"></span>Agents</div>
    <div class="pill"><span class="pill-dot"></span>Editor</div>
    <div class="pill"><span class="pill-dot"></span>Terminals</div>
    <div class="pill"><span class="pill-dot"></span>Git</div>
    <div class="pill"><span class="pill-dot"></span>Browser</div>
  </div>

  <div class="footer-section">
    <div class="cta-button">buildwithtabs.com</div>
    <div class="meta-info">
      Public beta for Windows<br>
      Open source workbench
    </div>
  </div>
</div>
</body>
</html>
"""

def build_box_art_html(scale: float, fonts: dict, dark_mode: bool = False) -> str:
    size = int(1080 * scale)

    if dark_mode:
        bg_gradient = f"radial-gradient({int(1100*scale)}px {int(1100*scale)}px at 50% 40%, #151928 0%, #0A0B10 65%, #050608 100%)"
        plate_bg = "linear-gradient(145deg, #181d28 0%, #0c0e14 100%)"
        plate_border = "rgba(143, 224, 200, 0.3)"
        mark_color = "#8FE0C8"
        dot_color = "rgba(243, 239, 233, 0.06)"
        badge_color = "#8FE0C8"
        badge_border = "rgba(143, 224, 200, 0.35)"
        badge_bg = "rgba(143, 224, 200, 0.12)"
    else:
        bg_gradient = f"radial-gradient({int(1100*scale)}px {int(1100*scale)}px at 50% 40%, #2547ff 0%, #0E2AF3 55%, #081cb8 100%)"
        plate_bg = "linear-gradient(145deg, #1838ff 0%, #0E2AF3 100%)"
        plate_border = "rgba(243, 239, 233, 0.28)"
        mark_color = "#F3EFE9"
        dot_color = "rgba(243, 239, 233, 0.08)"
        badge_color = "#F3EFE9"
        badge_border = "rgba(243, 239, 233, 0.35)"
        badge_bg = "rgba(243, 239, 233, 0.14)"

    return f"""<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
@font-face {{
  font-family: "Overused";
  font-weight: 500;
  src: url("data:font/woff2;base64,{fonts['OverusedGrotesk-Medium.woff2']}") format("woff2");
}}
@font-face {{
  font-family: "Overused";
  font-weight: 600;
  src: url("data:font/woff2;base64,{fonts['OverusedGrotesk-SemiBold.woff2']}") format("woff2");
}}
@font-face {{
  font-family: "Overused";
  font-weight: 700;
  src: url("data:font/woff2;base64,{fonts['OverusedGrotesk-Bold.woff2']}") format("woff2");
}}

:root {{
  --ink: #0a0b10;
  --ivory: #f3efe9;
  --blue: #0e2af3;
  --accent: #8fe0c8;
}}

* {{ box-sizing: border-box; margin: 0; padding: 0; }}
html, body {{
  width: {size}px;
  height: {size}px;
  overflow: hidden;
  background: var(--blue);
  color: var(--ivory);
  font-family: "Overused", -apple-system, sans-serif;
  -webkit-font-smoothing: antialiased;
}}

.stage {{
  position: relative;
  width: {size}px;
  height: {size}px;
  background: {bg_gradient};
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}}

.stage::before {{
  content: "";
  position: absolute;
  inset: 0;
  background-image: radial-gradient({dot_color} {1.5*scale}px, transparent {1.6*scale}px);
  background-size: {36*scale}px {36*scale}px;
  pointer-events: none;
}}

.plate {{
  position: relative;
  width: {480*scale}px;
  height: {480*scale}px;
  border-radius: {105*scale}px;
  background: {plate_bg};
  border: {2*scale}px solid {plate_border};
  box-shadow: 0 {45*scale}px {100*scale}px rgba(2, 6, 60, 0.65), 0 {16*scale}px {36*scale}px rgba(0, 0, 0, 0.4);
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: {48*scale}px;
}}

.plate-mark {{
  width: {344*scale}px;
  height: {344*scale}px;
}}

.brand-row {{
  position: relative;
  display: flex;
  align-items: center;
  gap: {16*scale}px;
  margin-bottom: {20*scale}px;
}}

.brand-word {{
  width: {290*scale}px;
  height: {61*scale}px;
}}

.badge-ide {{
  font-family: "Overused";
  font-weight: 700;
  font-size: {15*scale}px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  padding: {5*scale}px {14*scale}px;
  border-radius: {16*scale}px;
  background: {badge_bg};
  border: {1.5*scale}px solid {badge_border};
  color: {badge_color};
}}

.tagline {{
  position: relative;
  font-size: {38*scale}px;
  line-height: 1.1;
  font-weight: 500;
  color: var(--ivory);
  letter-spacing: -0.015em;
  margin-bottom: {12*scale}px;
  text-align: center;
}}

.subtitle {{
  position: relative;
  font-size: {15*scale}px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: rgba(243, 239, 233, 0.75);
  text-align: center;
}}
</style>
</head>
<body>
<div class="stage">
  <div class="plate">
    <svg class="plate-mark" viewBox="0 0 390 390">
      <path fill="{mark_color}" fill-rule="evenodd" d="{SYMBOL_PATH_1}"/>
      <path fill="{mark_color}" d="{SYMBOL_PATH_2}"/>
    </svg>
  </div>

  <div class="brand-row">
    <svg class="brand-word" viewBox="0 0 386 81">
      <path fill="#F3EFE9" fill-rule="evenodd" d="{WORDMARK_PATH}"/>
    </svg>
    <span class="badge-ide">IDE</span>
  </div>

  <div class="tagline">Every project. One window.</div>
  <div class="subtitle">The Agentic Development Workbench</div>
</div>
</body>
</html>
"""

def build_icon_svg(size: int, pad_win: bool = True, dark_mode: bool = False) -> str:
    # Windows Desktop spec: plate size is 896 / 1024 of canvas
    p = round(size * 896 / 1024) if pad_win else size
    offset = (size - p) / 2
    rx = p * 224 / 1024
    scale = (p / 1024) * 1.88
    tx = offset + 145 * (p / 1024)
    ty = offset + 144 * (p / 1024)

    plate_fill = "#111318" if dark_mode else "#0E2AF3"
    mark_fill = "#F3EFE9"

    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">
  <rect x="{offset}" y="{offset}" width="{p}" height="{p}" rx="{rx}" fill="{plate_fill}"/>
  <g transform="translate({tx} {ty}) scale({scale})">
    <path fill="{mark_fill}" fill-rule="evenodd" d="{SYMBOL_PATH_1}"/>
    <path fill="{mark_fill}" d="{SYMBOL_PATH_2}"/>
  </g>
</svg>"""

def render_svg_with_chrome(svg_content: str, output_png: str, size: int):
    tmp_svg = f"/tmp/render_icon_{size}_{os.path.basename(output_png)}.svg"
    with open(tmp_svg, "w", encoding="utf-8") as f:
        f.write(svg_content)

    cmd = [
        CHROME_BIN,
        "--headless",
        f"--screenshot={output_png}",
        f"--window-size={size},{size}",
        "--hide-scrollbars",
        "--default-background-color=00000000",
        f"file://{tmp_svg}",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Chrome headless failed to render icon {output_png}: {res.stderr}")

    if os.path.exists(tmp_svg):
        os.remove(tmp_svg)

    im = Image.open(output_png)
    if im.size != (size, size):
        raise ValueError(f"Rendered icon {output_png} has size {im.size}, expected ({size}, {size})")
    print(f"  [✓] Generated {os.path.basename(output_png)}: {im.size[0]}×{im.size[1]} ({im.mode})")

def copy_alias(src: str, dst: str):
    shutil.copy2(src, dst)
    print(f"  [→] Alias: {os.path.basename(dst)} -> {os.path.basename(src)}")

def main():
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    print(f"\n========================================================")
    print(f"  Tabs IDE — Microsoft Store Artwork Generator")
    print(f"  Output directory: {OUTPUT_DIR}")
    print(f"========================================================\n")

    fonts = load_base64_fonts()
    app_dark_b64 = load_app_dark_b64()

    # 1. Store Logos: 2:3 Poster Art
    print("Generating Store Logos: 2:3 Poster Art...")
    poster_1x_path = os.path.join(OUTPUT_DIR, "PosterArt-720x1080.png")
    poster_2x_path = os.path.join(OUTPUT_DIR, "PosterArt-1440x2160.png")
    render_html_to_png(build_poster_art_html(1.0, fonts, app_dark_b64), poster_1x_path, 720, 1080)
    render_html_to_png(build_poster_art_html(2.0, fonts, app_dark_b64), poster_2x_path, 1440, 2160)

    # Dark variants for Poster Art
    poster_dark_1x_path = os.path.join(OUTPUT_DIR, "PosterArt-Dark-720x1080.png")
    poster_dark_2x_path = os.path.join(OUTPUT_DIR, "PosterArt-Dark-1440x2160.png")
    render_html_to_png(build_poster_art_html(1.0, fonts, app_dark_b64, dark_mode=True), poster_dark_1x_path, 720, 1080)
    render_html_to_png(build_poster_art_html(2.0, fonts, app_dark_b64, dark_mode=True), poster_dark_2x_path, 1440, 2160)

    # 2. Store Logos: 1:1 Box Art
    print("\nGenerating Store Logos: 1:1 Box Art...")
    box_1x_path = os.path.join(OUTPUT_DIR, "BoxArt-1080x1080.png")
    box_2x_path = os.path.join(OUTPUT_DIR, "BoxArt-2160x2160.png")
    render_html_to_png(build_box_art_html(1.0, fonts), box_1x_path, 1080, 1080)
    render_html_to_png(build_box_art_html(2.0, fonts), box_2x_path, 2160, 2160)

    # Dark variants for Box Art
    box_dark_1x_path = os.path.join(OUTPUT_DIR, "BoxArt-Dark-1080x1080.png")
    box_dark_2x_path = os.path.join(OUTPUT_DIR, "BoxArt-Dark-2160x2160.png")
    render_html_to_png(build_box_art_html(1.0, fonts, dark_mode=True), box_dark_1x_path, 1080, 1080)
    render_html_to_png(build_box_art_html(2.0, fonts, dark_mode=True), box_dark_2x_path, 2160, 2160)

    # 3. Store Display Images: App Tile Icon — 300 × 300 px
    print("\nGenerating Store Display Images: App Tile Icon (300 × 300)...")
    app_tile_path = os.path.join(OUTPUT_DIR, "AppTileIcon-300x300.png")
    render_svg_with_chrome(build_icon_svg(300, pad_win=True), app_tile_path, 300)
    app_tile_solid_path = os.path.join(OUTPUT_DIR, "AppTileIcon-Solid-300x300.png")
    render_svg_with_chrome(build_icon_svg(300, pad_win=False), app_tile_solid_path, 300)

    # 4. Store Display Images: Store Icon — 150 × 150 px
    print("\nGenerating Store Display Images: Store Icon (150 × 150)...")
    store_icon_150_path = os.path.join(OUTPUT_DIR, "StoreIcon-150x150.png")
    render_svg_with_chrome(build_icon_svg(150, pad_win=True), store_icon_150_path, 150)
    store_icon_150_solid_path = os.path.join(OUTPUT_DIR, "StoreIcon-Solid-150x150.png")
    render_svg_with_chrome(build_icon_svg(150, pad_win=False), store_icon_150_solid_path, 150)

    # 5. Store Display Images: Store Icon — 71 × 71 px
    print("\nGenerating Store Display Images: Store Icon (71 × 71)...")
    store_icon_71_path = os.path.join(OUTPUT_DIR, "StoreIcon-71x71.png")
    render_svg_with_chrome(build_icon_svg(71, pad_win=True), store_icon_71_path, 71)
    store_icon_71_solid_path = os.path.join(OUTPUT_DIR, "StoreIcon-Solid-71x71.png")
    render_svg_with_chrome(build_icon_svg(71, pad_win=False), store_icon_71_solid_path, 71)

    # Create kebab-case aliases for complete compatibility
    print("\nCreating canonical kebab-case aliases...")
    copy_alias(poster_1x_path, os.path.join(OUTPUT_DIR, "poster-art-720x1080.png"))
    copy_alias(poster_2x_path, os.path.join(OUTPUT_DIR, "poster-art-1440x2160.png"))
    copy_alias(box_1x_path, os.path.join(OUTPUT_DIR, "box-art-1080x1080.png"))
    copy_alias(box_2x_path, os.path.join(OUTPUT_DIR, "box-art-2160x2160.png"))
    copy_alias(app_tile_path, os.path.join(OUTPUT_DIR, "app-tile-icon-300x300.png"))
    copy_alias(store_icon_150_path, os.path.join(OUTPUT_DIR, "store-icon-150x150.png"))
    copy_alias(store_icon_71_path, os.path.join(OUTPUT_DIR, "store-icon-71x71.png"))

    print("\nAll assets generated and verified successfully!")

if __name__ == "__main__":
    main()

