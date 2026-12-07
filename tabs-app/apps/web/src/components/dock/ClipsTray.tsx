import type { Dispatch, SetStateAction } from "react";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  ClipboardListIcon,
  PanelRightCloseIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { MotionEnter } from "../ui/motion-enter";
import { rangeLabel, type Clip } from "./clipsData";

/** The clip tray: what you picked, in order, with a note, ready to go to the chat as one message. */
export function ClipsTray({
  clips,
  note,
  notice,
  busy,
  sourceCount,
  onNote,
  onMove,
  onRemove,
  onSend,
  onCopy,
  onClear,
  onCollapse,
  registerClip,
}: {
  clips: Clip[];
  note: string;
  notice: string | null;
  busy: boolean;
  sourceCount: number;
  onNote: Dispatch<SetStateAction<string>>;
  onMove: (id: string, delta: number) => void;
  onRemove: (id: string) => void;
  onSend: () => void;
  onCopy: () => void;
  onClear: () => void;
  onCollapse: () => void;
  registerClip: (id: string, el: HTMLElement | null) => void;
}) {
  return (
    <MotionEnter preset="panel" className="dock-clips-tray-inner">
      <div className="dock-clips-tray-head">
        <h2>
          Clip tray <span className="dock-clips-count">{clips.length}</span>
        </h2>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Collapse clip tray"
          title="Collapse"
          onClick={onCollapse}
        >
          <PanelRightCloseIcon />
        </Button>
      </div>
      <div className="dock-clips-tray-list" data-dock-scroll>
        {clips.length === 0 ? (
          <div className="dock-clips-tray-empty">
            <ClipboardListIcon className="size-5" aria-hidden="true" />
            <p>
              Select lines, then press <kbd>C</kbd> to keep them here. Clips from different commands
              go to the chat as one message.
            </p>
          </div>
        ) : (
          <ol>
            {clips.map((clip, index) => (
              <li key={clip.id} className="dock-clips-clip" ref={(el) => registerClip(clip.id, el)}>
                <MotionEnter className="dock-clips-clip-card">
                  <div className="dock-clips-clip-head">
                    <b title={`${clip.label} · ${rangeLabel(clip.start, clip.end)}`}>
                      {clip.label} · {rangeLabel(clip.start, clip.end)}
                    </b>
                    <span className="dock-clips-clip-actions">
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Move clip from ${clip.label} up`}
                        disabled={index === 0}
                        onClick={() => onMove(clip.id, -1)}
                      >
                        <ChevronUpIcon />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Move clip from ${clip.label} down`}
                        disabled={index === clips.length - 1}
                        onClick={() => onMove(clip.id, 1)}
                      >
                        <ChevronDownIcon />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Remove clip from ${clip.label}, ${rangeLabel(clip.start, clip.end)}`}
                        onClick={() => onRemove(clip.id)}
                      >
                        <XIcon />
                      </Button>
                    </span>
                  </div>
                  <pre className="dock-clips-clip-preview">
                    {clip.lines.slice(0, 3).join("\n")}
                    {clip.lines.length > 3 ? `\n… ${clip.lines.length - 3} more` : ""}
                  </pre>
                </MotionEnter>
              </li>
            ))}
          </ol>
        )}
      </div>
      <div className="dock-clips-compose">
        {notice && (
          <p className="dock-clips-notice" role="status">
            {notice}
          </p>
        )}
        <label>
          <textarea
            aria-label="Note for the agent"
            value={note}
            onChange={(event) => onNote(event.target.value)}
            placeholder="What do you want the agent to do?"
            rows={3}
          />
        </label>
        <p className="dock-clips-compose-hint">
          {clips.length > 1 && sourceCount > 1
            ? `${clips.length} clips from ${sourceCount} commands, as one message.`
            : "Nothing is sent. It lands in the chat draft."}
        </p>
        <div className="dock-clips-compose-actions">
          <Button size="sm" disabled={clips.length === 0 || busy} onClick={onSend}>
            Add all to chat
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={clips.length === 0 || busy}
            onClick={onCopy}
          >
            Copy all
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            className="dock-clips-clear"
            aria-label="Clear tray"
            title="Clear tray"
            disabled={clips.length === 0 && !note}
            onClick={onClear}
          >
            <Trash2Icon />
          </Button>
        </div>
      </div>
    </MotionEnter>
  );
}
