import type { DesktopSshPasswordPromptRequest } from "@tabs/contracts";
import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { supportingFont } from "./fonts";

/** The SSH password request from the desktop bridge. The password goes to the local ssh process only. */
export function SshPasswordDialog({
  prompt,
  onAnswer,
}: {
  prompt: DesktopSshPasswordPromptRequest | null;
  onAnswer: (password: string | null) => void;
}) {
  return (
    <Dialog open={prompt !== null} onOpenChange={(open) => !open && onAnswer(null)}>
      <DialogContent className="max-w-[440px]">
        {prompt ? (
          <PasswordForm key={prompt.requestId} prompt={prompt} onAnswer={onAnswer} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function PasswordForm({
  prompt,
  onAnswer,
}: {
  prompt: DesktopSshPasswordPromptRequest;
  onAnswer: (password: string | null) => void;
}) {
  const [password, setPassword] = useState("");
  const fieldId = useId();
  return (
    <>
      <DialogHeader>
        <DialogTitle>Password needed</DialogTitle>
        <DialogDescription>
          The machine{" "}
          <span className="font-medium text-foreground">
            {prompt.username ? `${prompt.username}@` : ""}
            {prompt.destination}
          </span>{" "}
          asked for a password. Tabs uses it once to sign in.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (password) onAnswer(password);
          }}
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={fieldId} className="text-xs font-medium" style={supportingFont}>
              {prompt.prompt || "Password"}
            </label>
            <Input
              id={fieldId}
              aria-label="SSH password"
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <p className="text-xs leading-relaxed text-muted-foreground" style={supportingFont}>
              Sent straight to the local SSH process. Tabs does not save it.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => onAnswer(null)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={password.length === 0}>
              Continue
            </Button>
          </div>
        </form>
      </DialogPanel>
    </>
  );
}
