import "../index.css";
import "@xterm/xterm/css/xterm.css";
import { Terminal } from "@xterm/xterm";
import { expect, it } from "vitest";

// Every app stylesheet ends up in the same document as the terminal once its screen has loaded.
import.meta.glob("../**/*.css", { eager: true });

it("leaves xterm's own elements unstyled by app class names", async () => {
  // xterm.js names internal elements after the platform, such as "mac" on macOS. A short app
  // class with the same name once capped every terminal at 70% of the window.
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:800px;height:1000px";
  document.body.append(host);
  const terminal = new Terminal({ rows: 50 });
  try {
    terminal.open(host);
    const scroller = host.querySelector<HTMLElement>(".xterm-scrollable-element")!;
    expect(scroller).not.toBeNull();
    // Force the class so the check also holds on Linux and Windows runners.
    scroller.classList.add("mac", "windows", "linux");
    const style = getComputedStyle(scroller);
    expect(style.maxHeight).toBe("none");
    expect(style.padding).toBe("0px");
    expect(style.overflowY).not.toBe("auto");
  } finally {
    terminal.dispose();
    host.remove();
  }
});
