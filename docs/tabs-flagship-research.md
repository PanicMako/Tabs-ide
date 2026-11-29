# Flagship ideas for Tabs, take two

26 November 2026 · Research and product proposal (no implementation)

The bar here is that someone posts a clip and other agentic IDE users reply "why doesn't mine do this?" Each idea takes one interaction that people already love in another product and gives it a job only Tabs can do, because only Tabs has the editor, agents, terminal and live app in the same tab.

1. **Timelapse.** Your app builds itself like a Procreate painting. Scrub back to when it looked right, or export the clip.
2. **Trace.** Hold ⌥ over any value on your running page and arrows fly across the panes to the code, the API response and the database row that produced it. This is Excel's Trace Precedents for a whole app.
3. **This, That, Here.** Hold a key, talk and point. "Make *this* look like *that* and put it *here*" works across code, terminal and page. Put-That-There (MIT, 1980), brought to agents.

---

## 1. Timelapse (my pick)

### What it feels like

Every project tab silently keeps a filmstrip of your app. Tabs captures a frame of the live preview each time an agent finishes a turn, you save a file, or the route reloads. Open Quick Actions and choose **Timelapse**. Your browser pane turns into a scrubber with a thin filmstrip under it.

- **Drag to scrub.** The page plays forward: blank scaffold, wrong colours, layout fixed, dark mode, final polish. Each frame has a small label for the agent turn or commit that produced it, such as "Agent: tighten pricing cards".
- **Click a frame** to see that version live. Tabs opens that turn's checkpoint in the comparison view next to the current version, as a running page you can click rather than a screenshot.
- **Press Restore here** to roll the code back to that frame. This uses the turn checkpoints Tabs already has, so restore is a real operation, not a new system.
- **Press Export** to get a 15- or 30-second clip of the app building itself. Optionally include a corner inset of the diff ticking by and a "Built in Tabs · 2 h 14 m · 38 agent turns" end card. It's ready to post.

### The problem it solves

Anyone who has worked with agents on UI knows the moment: "it looked better three turns ago." Today you get back there by guessing. You restore a checkpoint, reload, look, and go back again. Checkpoint lists show you code and messages, but the thing you remember is what the screen looked like. Timelapse lets you find the version by its looks.

The second job is showing your work. People already post sped-up screen recordings of apps being built with agents. Those are manual, long and messy. Timelapse makes a clean clip by default, so every Tabs user carries a little demo of Tabs around with them.

### The 15-second clip

1. (0–6 s) Drag the scrubber. A landing page builds itself in fast-forward.
2. (6–10 s) Stop on the frame where the hero looked best and press Restore. The live app snaps back to it.
3. (10–15 s) Press Export, and the clip plays with the Tabs end card.

### Where it comes from

- **Procreate Time-lapse Replay** records every stroke. You can replay it by sliding across the canvas and export the full timelapse or a 30-second highlight cut ([Procreate Handbook](https://help.procreate.com/procreate/handbook/actions/actions-video), [help article](https://help.procreate.com/articles/gZrGyA-time-lapse)). Those clips are a big part of why Procreate spreads on social media. Artists share how a picture was made, not just the finished picture.
- **Video editors' scrubbing and filmstrip**, which everyone already knows how to use.

### Who is close, and what they don't do

| Product | What exists | What's missing |
| --- | --- | --- |
| **Lovable** | Version history, previewing an older version, opening it full screen ([docs](https://docs.lovable.dev/features/projects/history)) | One version at a time from a list. No scrubbing, no clip. Cloud-hosted apps only. |
| **Bolt** | A visual timeline of backups you can preview before restoring ([docs](https://support.bolt.new/building/using-bolt/rollback-backup)) | Same: pick and preview, no fast visual search, no export. |
| **Replit** | Checkpoints with rollback and live previews of earlier app versions ([docs](https://docs.replit.com/core-concepts/agent/checkpoints-and-rollbacks), [Neon post](https://neon.com/blog/replit-app-history-powered-by-neon-branches)) | Same pattern, for cloud apps only. |
| **Cursor, Claude Code, Tabs today** | Per-turn code checkpoints with restore | No visual record at all. |

App builders already know that previewing old versions matters. Nobody turns that history into something you can scrub or share, and no desktop IDE that runs your local app records it at all. That gap is what people would ask their own tool for.

### What Tabs already has

- Per-turn checkpoints with restore ([MessagesTimeline.tsx](../tabs-app/apps/web/src/components/chat/MessagesTimeline.tsx), `checkpointRef` in [types.ts](../tabs-app/apps/web/src/types.ts)).
- Browser page capture ([browserHostManager.ts](../tabs-app/apps/desktop/src/browserHostManager.ts)).
- A side-by-side comparison view ([BrowserComparisonView.tsx](../tabs-app/apps/web/src/components/browser/BrowserComparisonView.tsx)).
- Quick Actions to open it from.

The new pieces are a frame store, which holds small compressed frames per project, plus the scrubber and the clip encoder.

### The quickest way to find out if it's real

1. **Build the frame store only.** Capture a frame after every agent turn for a week on your own projects, and don't show it.
2. **Review the week.** At the end, make the clips by hand from those frames and look at two things.
   - **Is the clip worth posting?** If most clips are boring, mostly identical frames, the sharing half is dead. Capture on visual change instead of on every turn, or drop sharing.
   - **Would you have used it?** Count the times that week you went hunting through checkpoints for "the good version". If it's zero, the restore half is weak.

---

## 2. Trace

### What it feels like

Your running checkout page says **Total: $42.18**, and it's wrong. Hold **⌥** and hover it. Blue arrows draw out of the number, Excel-style, and land on four things:

1. The component that rendered it (`CartSummary.tsx:31`), in the editor pane.
2. The field in the network response it came from (`GET /api/cart → totals.grand`).
3. The server handler that built that response (`cart.ts:88`).
4. The database row it was read from (`orders #42, column total_cents`), in a Dock or terminal query result.

Press ⌥ again to go one level further back, as Excel does with each click. Click any arrow's end to open it. If the value was transformed on the way, for example cents to dollars or summed from three line items, the arrow turns red at the step where the number changed. That's usually where the bug is. Drag the whole trace into an agent chat and it arrives with all four places attached.

### The problem it solves

"Where does this number come from?" is one of the most common, most tedious debugging chains in web work. You inspect the element, find the component, find the hook, open the Network tab, find the request, find the route, find the query, then check the row. That's six tools and a lot of guessing. Agents do the same walk, slowly, by reading files.

### The 15-second clip

1. (0–4 s) A wrong total sits on the page. Hold ⌥ over it.
2. (4–10 s) Arrows fan out across the editor, network, server and database panes. One turns red at `cents / 10` in the handler. It should be `/ 100`.
3. (10–15 s) Click it. The editor opens on that line, you fix it, and the page total updates.

### Where it comes from

- **Excel's Trace Precedents** draws arrows from a cell to the cells feeding it. Each click goes one level further, and red arrows mark the cells that cause errors ([Microsoft support](https://support.microsoft.com/office/display-the-relationships-between-formulas-and-cells-a59bef2b-3701-46bf-8ff1-d3518771d507)). Spreadsheet users have had this for decades. App developers never got it for their own apps.

### Who is close

- **LocatorJS** jumps from an element to its React component, only that first hop ([GitHub](https://github.com/infi-pc/locatorjs)).
- **Replay.io** highlights which props changed between renders, and only inside a recording ([docs](https://docs.replay.io/reference-guide/react)).
- **OpenTelemetry and Sentry** link frontend and backend spans, but they need setup, and there's no hover-a-value interaction ([Sentry](https://sentry.io/resources/tracing-for-the-frontend-to-the-backend)).

I found nothing that goes from a value on screen to the database row. Tabs is unusually placed to do it because it already sits in the browser, the Dock server process and the terminal at the same time.

### How v1 could work without magic

Match the hovered text against values in the page's recent network responses. "42.18" or "4218" in a JSON field is a strong clue. Then use source maps for the component and the dev server's request log for the handler. The database hop can come later, through an opt-in development query log.

### The quickest way to find out if it's real

Take three of your real projects. Hover 30 visible values each, and check how often the value-matching alone finds the right network field. If it's under about 70%, the trick is too fuzzy and Trace needs framework instrumentation, which makes it a much bigger project.

---

## 3. This, That, Here

### What it feels like

Hold **Fn** and just talk while you move the mouse: "Make **this** button look like **that** one, and move it **here**." As you say each word, the thing under your cursor gets a quick outline and a numbered tag: the button in the live page, a button on another site, a spot in the layout. It works on anything in the tab, including a line in the editor, an error in the terminal, a file in Git or a step in an agent's plan. Let go of Fn and the agent gets your sentence with each "this", "that" and "here" swapped for the exact thing you pointed at.

### The problem it solves

Today, giving an agent precise context means copying, pasting, attaching and explaining: "the second button in the pricing card on /plans". Pointing is how people actually explain things to each other.

### Where it comes from, and the honest competitor note

- **Put-That-There** (Richard Bolt, MIT, SIGGRAPH 1980) let people point at a wall display while speaking, so that "that" and "there" were understood from the gesture ([paper](https://www.media.mit.edu/speech/papers/1980/bolt_SIGGRAPH80_put-that-there.pdf)).
- **Google DeepMind's Magic Pointer** (May 2026) already does the core of this in Chrome, with commands like "fix this" and "move that here" ([The Register](https://www.theregister.com/software/2026/05/13/googles-ai-enabled-mouse-pointer-understands-this-and-that/5240005)).
- Voice tools for coding such as Aqua and Wispr Flow read the screen to transcribe better, but don't use where you point ([Aqua](https://aquavoice.com/blog/voice-coding-cursor-claude-code)).

So the interaction is no longer new in general. What would be new is doing it inside a development tool, across code, terminal and page in one sentence. That's still a good feature, but it's the weakest claim to "nobody has this".

### The quickest way to find out if it's real

Speech-to-text with word timings, plus a log of what was under the mouse at each moment, is enough for a prototype. No model is needed to line them up. Run it for a week with you and one other person. Measure how often the tags land on what you meant, and whether you reach for it instead of typing.

---

## Why Timelapse wins

- **It's the only one that makes its own marketing.** Every exported clip is a Tabs demo in someone else's feed, the way Procreate timelapses spread Procreate.
- **The pain is real and universal for agent users.** "It looked better before" happens daily, and everyone else answers it with a list of checkpoints.
- **Tabs already has half of it.** Turn checkpoints and page capture already exist, so it's the least risky to build.
- **Nobody has the scrub-and-share version.** Lovable, Bolt and Replit proved that people want to see old versions, but only one at a time, in the cloud, with nothing to share.

Trace is the deeper developer feature and the bigger technical bet. I'd run its 30-value matching test in parallel, because it's cheap and tells you quickly whether Trace is a month or a quarter. This, That, Here is good, but Google got there first in the browser.

## Ideas I checked and dropped this round

- **Comment pins on the live app that start agents.** Pincushion, Agent Comments, PinAppAI and Vynix already do it ([Pincushion](https://www.pincushion.io/), [Agent Comments](https://github.com/RatulMaharaj/agent-comments)).
- **Gource-style live map of agents moving through the repo.** It looks great, but it's a dashboard, not something you'd use daily.
- **3D "exploded" view of the page.** Edge DevTools has a 3D view and Xcode has had one for years.
