import gsap from "gsap";
import { useLayoutEffect, useRef, useState } from "react";
import { MOTION_EASE } from "../../lib/motion";
import { useSurfaceMotionSettings } from "../../panelAnimations";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Failure } from "./IssueControls";
import type { IssueWorkspaceModel } from "./useIssueWorkspace";
import "./issues.css";

/** The inline Open-by-URL row under a layout's header. It eases open and closed. */
export function IssueOpenByUrlRow({ model }: { model: IssueWorkspaceModel }) {
  const open = model.showLink;
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const row = useRef<HTMLDivElement>(null);
  const { active, seconds } = useSurfaceMotionSettings();

  useLayoutEffect(() => {
    const node = row.current;
    if (!mounted || !node) return;
    gsap.killTweensOf(node);
    if (open) {
      if (!active) {
        gsap.set(node, { clearProps: "height,opacity" });
        return;
      }
      gsap.fromTo(
        node,
        { height: 0, opacity: 0 },
        {
          height: "auto",
          opacity: 1,
          duration: seconds(0.4),
          ease: MOTION_EASE.enter,
          clearProps: "height,opacity",
        },
      );
    } else if (!active) {
      setMounted(false);
    } else {
      gsap.to(node, {
        height: 0,
        opacity: 0,
        duration: seconds(0.24),
        ease: MOTION_EASE.exit,
        onComplete: () => setMounted(false),
      });
    }
    return () => {
      gsap.killTweensOf(node);
    };
  }, [open, mounted, active, seconds]);

  if (!mounted) return null;
  return (
    <div ref={row} className="issue-url-row" data-slot="issue-url-row">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          model.submitUrl();
        }}
      >
        <div className="issue-url-line">
          <Input
            unstyled
            autoFocus
            aria-label="Issue URL"
            placeholder="Paste an issue link"
            inputMode="url"
            maxLength={4096}
            className="issue-url-input"
            value={model.url}
            onChange={(event) => model.changeUrl(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={!model.url.trim() || model.resolve.isPending}>
            Open issue
          </Button>
        </div>
        <Failure error={model.resolve.error} />
      </form>
    </div>
  );
}
