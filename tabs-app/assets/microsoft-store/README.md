# Microsoft Store Artwork for Tabs IDE

This directory contains the complete set of official, production-ready artwork and display images for the **Tabs IDE** Microsoft Store listing (Windows Partner Center).

The artwork uses the Tabs IDE vector marks, Overused Grotesk, and the dark workbench image (`app-dark.png`).

---

## Asset Catalog & Microsoft Partner Center Mapping

| Partner Center Upload Field    | Filename                  | Dimensions         | Aspect Ratio | Color Space   | Notes                                                             |
| :----------------------------- | :------------------------ | :----------------- | :----------- | :------------ | :---------------------------------------------------------------- |
| **Poster Art (1x)**            | `PosterArt-720x1080.png`  | **720 × 1080 px**  | 2:3          | sRGB          | Standard-resolution portrait artwork.                             |
| **Poster Art (2x / High-Res)** | `PosterArt-1440x2160.png` | **1440 × 2160 px** | 2:3          | sRGB          | High-resolution portrait artwork.                                 |
| **Box Art (1x)**               | `BoxArt-1080x1080.png`    | **1080 × 1080 px** | 1:1 Square   | sRGB (24-bit) | Primary square promotional art for collections and product pages. |
| **Box Art (2x / High-Res)**    | `BoxArt-2160x2160.png`    | **2160 × 2160 px** | 1:1 Square   | sRGB (24-bit) | High-DPI square collection art for high-resolution displays.      |
| **App Tile Icon**              | `AppTileIcon-300x300.png` | **300 × 300 px**   | 1:1 Square   | RGBA (32-bit) | Windows Store App Tile / Start Menu tile (standard 87.5% plate).  |
| **Store Icon (Medium)**        | `StoreIcon-150x150.png`   | **150 × 150 px**   | 1:1 Square   | RGBA (32-bit) | Medium Store listing icon, search results, library view.          |
| **Store Icon (Small)**         | `StoreIcon-71x71.png`     | **71 × 71 px**     | 1:1 Square   | RGBA (32-bit) | Compact Store icon for search suggestions and lists.              |

Partner Center has one slot per artwork type. Use the high-resolution poster and box art in the two upper slots and the three standard icons in the lower **Store display images** slots. Some Partner Center screens label the poster slot **9:16 Poster art**. Match the pixel dimensions shown in the slot, which give a 2:3 ratio. [Microsoft Store artwork specifications](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/screenshots-and-images)

Lowercase aliases contain the same artwork as their listed counterparts.

---

## Alternate Editions Provided

### 1. Dark Edition Variants (Store Logos)

For dark-mode storefront features or developer-focused curation banners:

- `PosterArt-Dark-720x1080.png` (720 × 1080 px)
- `PosterArt-Dark-1440x2160.png` (1440 × 2160 px)
- `BoxArt-Dark-1080x1080.png` (1080 × 1080 px)
- `BoxArt-Dark-2160x2160.png` (2160 × 2160 px)

### 2. Unpadded Icon Variants (Display Images)

These plates extend to the canvas edges and retain transparent rounded corners:

- `AppTileIcon-Solid-300x300.png` (300 × 300 px)
- `StoreIcon-Solid-150x150.png` (150 × 150 px)
- `StoreIcon-Solid-71x71.png` (71 × 71 px)

---

## Design System & Brand Compliance

- **Brand Colors:**
  - **Signature Cobalt Blue:** `#0E2AF3` (Hero background and squircle plate)
  - **Tabs Ivory / Cream:** `#F3EFE9` (Logo mark, primary headlines, call-to-action)
  - **Mint Accent:** `#8FE0C8` (Pill indicators, active highlights)
  - **Dark App Surface:** `#0A0B10` / `#181B1E` (Dark window chrome and code editor)
- **Typography:**
  - **Overused Grotesk (Medium / SemiBold / Bold)** for the tagline, supporting text, and badges.
- **Compositional Adaptation:**
  - **Poster Art (2:3):** The Tabs IDE wordmark leads the poster. The tagline and dark workbench preview sit beneath it.
  - **Box Art (1:1):** Centered, commanding presentation featuring an elevated 3D-shadowed Tabs squircle emblem, bold geometric TABS wordmark, "IDE" badge, and centered tagline with generous safe margins.
  - **Display Icons (300, 150, 71):** Vector-crisp, optical plate scaling matching the Windows desktop packaging specification (`size * 896 / 1024` with transparent margins so Windows tile masks never clip the corner radii).

---

## Regeneration Script

From the repository root, run the generator to write its output to `tabs-app/assets/microsoft-store`.

```bash
python3 scripts/generate-microsoft-store-artwork.py
```
