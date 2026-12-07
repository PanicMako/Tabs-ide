import type { DesktopDiscoveredSshHost, DesktopSshEnvironmentTarget } from "@tabs/contracts";
import { resolveRemotePairingTarget } from "@tabs/shared/remote";
import {
  validateRemoteHost,
  validateSshPort,
  validateSshTarget,
} from "~/connection/connectionInputValidation";

/** The three real ways to add a machine. T3 Code is SSH with `serverProduct: "t3"`. */
export type AddMethod = "link" | "ssh" | "t3";

export interface AddForm {
  readonly method: AddMethod;
  readonly address: string;
  readonly code: string;
  readonly settingsAccess: boolean;
  readonly peerManagement: boolean;
  readonly host: string;
  readonly port: string;
}

export const EMPTY_ADD_FORM: AddForm = {
  method: "link",
  address: "",
  code: "",
  settingsAccess: false,
  peerManagement: false,
  host: "",
  port: "22",
};

export interface AddMethodInfo {
  readonly id: AddMethod;
  /** Who it is for, as the first question's answer. */
  readonly title: string;
  /** The short name of the way in, for the checklist and the sub-line. */
  readonly name: string;
  /** When it is the right choice, in plain words. */
  readonly best: string;
  readonly desktopOnly: boolean;
}

export const ADD_METHODS: readonly AddMethodInfo[] = [
  {
    id: "link",
    title: "Enter an address and code",
    name: "Remote link",
    best: "Pair with another computer that already runs Tabs.",
    desktopOnly: false,
  },
  {
    id: "ssh",
    title: "Connect over SSH",
    name: "SSH",
    best: "Use a Linux machine you can sign in to.",
    desktopOnly: true,
  },
  {
    id: "t3",
    title: "Connect to T3 Code",
    name: "T3 Code",
    best: "Use SSH to reach a Linux machine with T3 Code installed.",
    desktopOnly: true,
  },
];

/** One question in the add flow. The first is always the method; the last is always the review. */
export type AddStepId = "method" | "address" | "code" | "access" | "host" | "ready";

/** The questions after the method, in order, for each way of adding a machine. */
export function stepsFor(method: AddMethod, isDesktop: boolean): readonly AddStepId[] {
  if (method === "link") {
    return isDesktop
      ? ["method", "address", "code", "access", "ready"]
      : ["method", "address", "code", "ready"];
  }
  return ["method", "host", "ready"];
}

/** Why this step's answer is not usable yet, or null. Steps with no wrong answer are always null. */
export function validateStep(form: AddForm, step: AddStepId): string | null {
  switch (step) {
    case "address":
      return validateRemoteHost(form.address);
    case "code":
      return form.code.trim() ? null : "Enter the pairing code.";
    case "host":
      return validateSshTarget(form.host) || validateSshPort(form.port);
    default:
      return null;
  }
}

/** The first question still needing an answer, or the review when every answer is usable. */
export function firstOpenStep(form: AddForm, isDesktop: boolean): AddStepId {
  const steps = stepsFor(form.method, isDesktop);
  return steps.find((step) => validateStep(form, step) !== null) ?? "ready";
}

/** The checks that must pass before a machine is added. */
export function validateAddForm(form: AddForm, isDesktop: boolean): string | null {
  if (form.method === "link") {
    const hostError = validateRemoteHost(form.address);
    if (hostError) return hostError;
    if (!form.code.trim()) return "Enter the pairing code.";
    if (form.settingsAccess && !isDesktop) {
      return "Pairing with settings access is only available in the desktop app.";
    }
    if (form.peerManagement && !isDesktop) {
      return "Pairing with linked-environment access is only available in the desktop app.";
    }
    return null;
  }
  if (!isDesktop) return "SSH machines can only be added from the Tabs desktop app.";
  return validateSshTarget(form.host) || validateSshPort(form.port);
}

/** Builds the SSH target, preferring a host found in the ssh config. */
export function buildSshTarget(
  form: AddForm,
  discovered: readonly DesktopDiscoveredSshHost[],
): DesktopSshEnvironmentTarget {
  const typed = form.host.trim();
  const port = Number.parseInt(form.port, 10);
  const match = discovered.find((entry) => entry.alias === typed);
  const base: DesktopSshEnvironmentTarget = match
    ? {
        alias: match.alias,
        hostname: match.hostname,
        username: match.username,
        port: Number.isFinite(port) ? port : match.port,
      }
    : (() => {
        const at = typed.lastIndexOf("@");
        return {
          alias: typed,
          hostname: at >= 0 ? typed.slice(at + 1) : typed,
          username: at >= 0 ? typed.slice(0, at) : null,
          port,
        };
      })();
  return form.method === "t3" ? { ...base, serverProduct: "t3" } : base;
}

export interface PasteDetection {
  readonly method: AddMethod;
  readonly patch: Partial<AddForm>;
  /** A short plain description of what was recognised. */
  readonly label: string;
}

/** Recognises a pasted pairing link, address, ssh command or user@host. */
export function detectPaste(
  text: string,
  discovered: readonly DesktopDiscoveredSshHost[] = [],
): PasteDetection | null {
  const value = text.trim();
  if (!value) return null;

  if (/^(https?|wss?):\/\//i.test(value)) {
    try {
      const target = resolveRemotePairingTarget({ pairingUrl: value });
      return {
        method: "link",
        patch: { address: target.httpBaseUrl.replace(/\/$/, ""), code: target.credential },
        label: "a pairing link (address and code found)",
      };
    } catch {
      // No code in the link: treat it as just an address.
    }
    if (validateRemoteHost(value) === null) {
      return { method: "link", patch: { address: value }, label: "a remote address" };
    }
    return null;
  }

  const ssh = /^ssh\s+(.+)$/i.exec(value);
  if (ssh) {
    const tokens = ssh[1]!.split(/\s+/);
    let port: string | undefined;
    let user: string | undefined;
    let destination: string | undefined;
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]!;
      if (token === "-p" && tokens[index + 1]) port = tokens[(index += 1)];
      else if (/^-p\d+$/.test(token)) port = token.slice(2);
      else if (token === "-l" && tokens[index + 1]) user = tokens[(index += 1)];
      else if (!token.startsWith("-")) destination = token;
    }
    if (!destination) return null;
    const host = user && !destination.includes("@") ? `${user}@${destination}` : destination;
    return {
      method: "ssh",
      patch: { host, ...(port && /^\d+$/.test(port) ? { port } : {}) },
      label: "an ssh command",
    };
  }

  if (/\s/.test(value)) return null;

  const known = discovered.find((entry) => entry.alias === value);
  if (known) {
    return {
      method: "ssh",
      patch: { host: known.alias, port: String(known.port ?? 22) },
      label: "a host from your ssh config",
    };
  }
  if (/^[^@/:]+@[^@/:]+$/.test(value)) {
    return { method: "ssh", patch: { host: value }, label: "a user@host address" };
  }
  if (/^[\w.-]+:\d{2,5}$/.test(value) && validateRemoteHost(value) === null) {
    return { method: "link", patch: { address: value }, label: "a remote address" };
  }
  return null;
}

export interface AddErrorInfo {
  readonly title: string;
  /** The question whose answer most likely caused it, so the page can jump straight back to it. */
  readonly focus: AddStepId;
  /** What went wrong, in plain words. */
  readonly detail: string;
  /** What to do about it. */
  readonly fix: string;
  /** The original message, for people who want it. */
  readonly raw: string;
}

/** Maps the messages the real connection APIs throw to a plain-language fix. */
export function explainAddError(method: AddMethod, error: unknown): AddErrorInfo {
  const raw = (error instanceof Error ? error.message : String(error)).trim();
  const text = raw.toLowerCase();
  const make = (
    title: string,
    detail: string,
    fix: string,
    focus: AddStepId = method === "link" ? "address" : "host",
  ): AddErrorInfo => ({
    title,
    focus,
    detail,
    fix,
    raw,
  });

  if (text.includes("with settings access")) {
    return make(
      "Settings access was not granted",
      "The other computer did not accept this code with settings access.",
      "On that computer open Settings, Let another device in, and make a new code that includes settings access. Or turn settings access off here.",
      "access",
    );
  }
  if (text.includes("different permissions")) {
    return make(
      "The permissions do not match",
      "The other computer answered with different permissions than requested.",
      "Update Tabs on that computer, then make a new code with settings access. Or turn settings access off here.",
      "access",
    );
  }
  if (text.includes("pairing code") && (text.includes("not accept") || text.includes("did not"))) {
    return make(
      "That pairing code was not accepted",
      "Codes work once and expire after a short time, so an old or used code fails.",
      "On the other computer make a fresh pairing code (or link) and paste it here.",
      "code",
    );
  }
  if (text.includes("enter a pairing code") || text.includes("missing its token")) {
    return make(
      "The pairing code is missing",
      "The address was found but there was no code with it.",
      "Paste the pairing code, or paste the full pairing link.",
      "code",
    );
  }
  if (
    text.includes("backend url") ||
    text.includes("pairing url is invalid") ||
    text.includes("valid remote environment address")
  ) {
    return make(
      "That address does not look right",
      "Tabs could not read it as a web address.",
      "Use the full address shown on the other computer, for example https://name.tailnet.ts.net:3773.",
    );
  }
  if (text.includes("only available in the desktop app")) {
    return make(
      "This needs the desktop app",
      "SSH and settings access work from the Tabs desktop app, not the web version.",
      "Open the Tabs desktop app on this Mac and add the machine there.",
    );
  }
  if (text.includes("permission denied") || text.includes("authentication failed")) {
    return make(
      "The machine refused your sign-in",
      "It did not accept your SSH key or password.",
      "Check the user name, make sure your key is in that machine's authorized_keys, or try again and enter the right password when asked.",
    );
  }
  if (text.includes("could not resolve hostname") || text.includes("nodename nor servname")) {
    return make(
      "That machine's name was not found",
      "No computer by that name could be found from this Mac.",
      "Check the spelling, or use its IP address. If it is on Tailscale, make sure Tailscale is running here.",
    );
  }
  if (
    text.includes("host key verification failed") ||
    text.includes("remote host identification")
  ) {
    return make(
      "The machine's identity changed",
      "SSH does not recognise this machine's host key.",
      "If you rebuilt the machine this is expected. Remove its old line from ~/.ssh/known_hosts in a terminal, then try again.",
    );
  }
  if (text.includes("connection refused")) {
    return make(
      "The machine refused the connection",
      "Something answered, but nothing is accepting connections on that port.",
      method === "link"
        ? "Check the port in the address, and that Tabs is running and sharing on that computer."
        : "Check the port, and that SSH is turned on for that machine.",
    );
  }
  if (
    text.includes("timed out") ||
    text.includes("timeout") ||
    text.includes("no route to host") ||
    text.includes("network is unreachable") ||
    text.includes("failed to fetch") ||
    text.includes("fetch failed") ||
    text.includes("networkerror") ||
    text.includes("load failed")
  ) {
    return make(
      "Could not reach the machine",
      "Nothing answered. It may be asleep, off, or on another network.",
      method === "link"
        ? "Check the address, and that both computers are on the same network or Tailscale."
        : "Check the host name, and that you can reach it from a terminal with ssh.",
    );
  }
  if (text.includes("node") && /\d+\.\d+/.test(text)) {
    return make(
      "The machine needs a newer Node",
      "Tabs sets up its server with Node, and this machine's version is too old.",
      "Install Node 22.12 or newer on that machine, then try again.",
    );
  }
  if (text.includes("different environment")) {
    return make(
      "That is a different machine",
      "The server that answered is not the one saved under this name.",
      "Remove the old entry, then add the machine again.",
    );
  }
  if (text.includes("t3 code")) {
    return make(
      "T3 Code did not accept the sign-in",
      "Tabs reached the machine but could not sign in to T3 Code.",
      "Make sure T3 Code is installed and running there, then try again.",
    );
  }
  if (text.includes("password") && (text.includes("cancel") || text.includes("expired"))) {
    return make(
      "No password was entered",
      "The machine asked for a password and none was given in time.",
      "Try again and enter the password when asked.",
    );
  }
  return make(
    "Could not add this machine",
    raw || "Something went wrong while connecting.",
    "Check the details and try again. The message below is exactly what came back.",
  );
}

/** What Tabs will really contact for a typed remote address, from the same resolver the save uses. */
export interface AddressPreview {
  /** The base URL Tabs will use, without the trailing slash. */
  readonly url: string;
  readonly host: string;
  readonly port: string | null;
  readonly secure: boolean;
  /** True when what was typed differs from the URL (a scheme was added or a path dropped). */
  readonly adjusted: boolean;
}

export function describeAddress(value: string): AddressPreview | null {
  const typed = value.trim();
  if (!typed || validateRemoteHost(typed) !== null) return null;
  try {
    const target = resolveRemotePairingTarget({ host: typed, pairingCode: "x" });
    const url = new URL(target.httpBaseUrl);
    const clean = target.httpBaseUrl.replace(/\/$/, "");
    return {
      url: clean,
      host: url.hostname,
      port: url.port || null,
      secure: url.protocol === "https:",
      adjusted: clean !== typed.replace(/\/$/, ""),
    };
  } catch {
    return null;
  }
}

export interface SshPreview {
  readonly alias: string;
  readonly hostname: string;
  readonly username: string | null;
  readonly port: number | null;
  /** True when the alias was found in the ssh config. */
  readonly fromConfig: boolean;
}

/** What the ssh target will be, from the same builder the save uses. Null until it is valid. */
export function describeSsh(
  form: AddForm,
  discovered: readonly DesktopDiscoveredSshHost[],
): SshPreview | null {
  if (validateSshTarget(form.host) !== null) return null;
  const target = buildSshTarget(form, discovered);
  return {
    alias: target.alias,
    hostname: target.hostname,
    username: target.username ?? null,
    port: Number.isFinite(target.port) ? (target.port as number) : null,
    fromConfig: discovered.some((entry) => entry.alias === form.host.trim()),
  };
}

/** The real stages of adding, in order, for the progress list. Link and SSH each make one call. */
export type AddStage = "verify" | "ssh" | "t3";

export function stagesFor(method: AddMethod): readonly { id: AddStage; label: string }[] {
  if (method === "link") return [{ id: "verify", label: "Reach the address and check the code" }];
  if (method === "ssh") return [{ id: "ssh", label: "Sign in over SSH and set up the server" }];
  return [
    { id: "ssh", label: "Sign in over SSH" },
    { id: "t3", label: "Connect to T3 Code" },
  ];
}

/** A saved machine that probably is the one being added, matched by its name. Null when none. */
export function findLikelyDuplicate(
  form: AddForm,
  machines: readonly { readonly id: string; readonly label: string; readonly isThisMac: boolean }[],
): string | null {
  const names: string[] = [];
  if (form.method === "link") {
    const address = describeAddress(form.address);
    if (address) names.push(address.host);
  } else {
    const host = form.host.trim();
    names.push(host, host.slice(host.lastIndexOf("@") + 1));
  }
  const wanted = names.map((name) => name.toLowerCase()).filter(Boolean);
  const match = machines.find(
    (machine) => !machine.isThisMac && wanted.includes(machine.label.trim().toLowerCase()),
  );
  return match ? match.label : null;
}
