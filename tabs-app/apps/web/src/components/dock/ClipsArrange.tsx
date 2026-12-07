import { memo, useMemo } from "react";
import { LayoutGridIcon } from "lucide-react";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import {
  LAYOUT_PRESETS,
  LAYOUT_PRESET_GROUPS,
  computeLayout,
  matchPreset,
  presetNeeds,
  presetTree,
  type LayoutNode,
} from "./dockLayout";

/** A tiny picture of a layout, drawn from the same tree the panes are drawn from. */
export const LayoutGlyph = memo(function LayoutGlyph({
  tree,
  highlight,
  className,
}: {
  tree: LayoutNode;
  /** Pane id to fill in. */
  highlight?: string | null;
  className?: string;
}) {
  const { panes } = useMemo(() => computeLayout(tree), [tree]);
  return (
    <span className={`dock-clips-glyph ${className ?? ""}`} aria-hidden="true">
      {panes.map(({ pane, rect }) => (
        <span
          key={pane.id}
          className="dock-clips-glyph-pane"
          data-on={pane.id === highlight || undefined}
          style={{
            left: `${rect.x * 100}%`,
            top: `${rect.y * 100}%`,
            width: `${rect.w * 100}%`,
            height: `${rect.h * 100}%`,
          }}
        >
          <i />
        </span>
      ))}
    </span>
  );
});

const PRESET_GLYPHS = new Map(LAYOUT_PRESETS.map((preset) => [preset.id, presetTree(preset.id)]));

/**
 * The Arrange menu: every way to tile the open terminals. Presets that need more terminals than
 * are open say so instead of silently doing nothing.
 */
export function ClipsArrangeMenu({
  tree,
  terminalCount,
  onApply,
  onEven,
}: {
  tree: LayoutNode;
  terminalCount: number;
  onApply: (presetId: string) => void;
  onEven: () => void;
}) {
  const current = matchPreset(tree);
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="icon-sm" />}
        aria-label="Arrange terminals"
        title="Arrange terminals"
      >
        <LayoutGridIcon className="size-4" />
      </MenuTrigger>
      <MenuPopup align="end" className="dock-clips-arrange">
        <MenuRadioGroup value={current ?? ""} onValueChange={(value) => onApply(String(value))}>
          {LAYOUT_PRESET_GROUPS.map((group, index) => (
            <MenuGroup key={group}>
              {index > 0 && <MenuSeparator />}
              <MenuGroupLabel>{group}</MenuGroupLabel>
              {LAYOUT_PRESETS.filter((preset) => preset.group === group).map((preset) => {
                const { enabled, needed } = presetNeeds(preset.id, terminalCount);
                return (
                  <MenuRadioItem key={preset.id} value={preset.id} disabled={!enabled} closeOnClick>
                    <span className="dock-clips-arrange-item">
                      <LayoutGlyph tree={PRESET_GLYPHS.get(preset.id)!} />
                      <span className="dock-clips-arrange-label">{preset.label}</span>
                      {!enabled && <small>Open {needed} terminals to use this</small>}
                    </span>
                  </MenuRadioItem>
                );
              })}
            </MenuGroup>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem disabled={tree.kind === "pane"} onClick={onEven}>
          <span className="dock-clips-arrange-item">
            <span className="dock-clips-arrange-label">Even out sizes</span>
          </span>
        </MenuItem>
        <p className="dock-clips-arrange-tip">Tip: drag a tab to the edge of a pane to split it.</p>
      </MenuPopup>
    </Menu>
  );
}
