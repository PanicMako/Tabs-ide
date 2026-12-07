import { describe, expect, it } from "vitest";
import {
  buildSshTarget,
  describeAddress,
  describeSsh,
  findLikelyDuplicate,
  stagesFor,
  detectPaste,
  EMPTY_ADD_FORM,
  explainAddError,
  firstOpenStep,
  stepsFor,
  validateAddForm,
} from "./addLogic";

const discovered = [
  {
    alias: "pi-lab",
    hostname: "10.0.0.4",
    username: "pat",
    port: 2222,
    source: "ssh-config" as const,
  },
];

describe("detectPaste", () => {
  it("reads a pairing link into address and code", () => {
    const d = detectPaste("https://mini.example.ts.net:3773/#token=ABC123");
    expect(d?.method).toBe("link");
    expect(d?.patch.code).toBe("ABC123");
    expect(d?.patch.address).toContain("mini.example.ts.net:3773");
  });
  it("reads ssh commands, user@host and config aliases", () => {
    expect(detectPaste("ssh -p 2222 pat@box")?.patch).toEqual({ host: "pat@box", port: "2222" });
    expect(detectPaste("pat@box")?.method).toBe("ssh");
    expect(detectPaste("pi-lab", discovered)?.patch.port).toBe("2222");
    expect(detectPaste("nonsense words")).toBeNull();
  });
});

describe("add logic", () => {
  it("validates before connecting", () => {
    expect(validateAddForm(EMPTY_ADD_FORM, true)).not.toBeNull();
    expect(
      validateAddForm({ ...EMPTY_ADD_FORM, address: "mini.local:3773", code: "x" }, false),
    ).toBeNull();
    expect(validateAddForm({ ...EMPTY_ADD_FORM, method: "ssh", host: "a@b" }, false)).toMatch(
      /desktop/,
    );
  });
  it("builds ssh and t3 targets", () => {
    const form = { ...EMPTY_ADD_FORM, method: "t3" as const, host: "pat@box", port: "22" };
    expect(buildSshTarget(form, [])).toEqual({
      alias: "pat@box",
      hostname: "box",
      username: "pat",
      port: 22,
      serverProduct: "t3",
    });
    expect(
      buildSshTarget({ ...form, method: "ssh", host: "pi-lab", port: "2222" }, discovered).hostname,
    ).toBe("10.0.0.4");
  });
  it("maps errors to plain fixes", () => {
    expect(
      explainAddError(
        "link",
        new Error("The server did not accept the pairing code. Get a new code and try again."),
      ).title,
    ).toMatch(/pairing code/);
    expect(explainAddError("ssh", new Error("Permission denied (publickey)")).title).toMatch(
      /refused/,
    );
    expect(explainAddError("ssh", new Error("weird")).title).toMatch(/Could not add/);
  });
});

describe("add steps", () => {
  it("lists the questions per method and hides settings access on the web", () => {
    expect(stepsFor("link", true)).toEqual(["method", "address", "code", "access", "ready"]);
    expect(stepsFor("link", false)).toEqual(["method", "address", "code", "ready"]);
    expect(stepsFor("ssh", true)).toEqual(["method", "host", "ready"]);
    expect(stepsFor("t3", true)).toEqual(["method", "host", "ready"]);
  });

  it("finds the first question still open", () => {
    expect(firstOpenStep({ ...EMPTY_ADD_FORM }, true)).toBe("address");
    const withAddress = { ...EMPTY_ADD_FORM, address: "https://mac.tailnet.ts.net:3773" };
    expect(firstOpenStep(withAddress, true)).toBe("code");
    expect(firstOpenStep({ ...withAddress, code: "abc" }, true)).toBe("ready");
    expect(firstOpenStep({ ...EMPTY_ADD_FORM, method: "ssh" }, true)).toBe("host");
    expect(firstOpenStep({ ...EMPTY_ADD_FORM, method: "ssh", host: "me@box" }, true)).toBe("ready");
  });
});

describe("previews", () => {
  it("shows the address Tabs will really use", () => {
    const a = describeAddress("mini.local:3773/some/path");
    expect(a).toMatchObject({ host: "mini.local", port: "3773", secure: true, adjusted: true });
    expect(a?.url).toBe("https://mini.local:3773");
    expect(describeAddress("https://mini.local:3773")?.adjusted).toBe(false);
    expect(describeAddress("not an address")).toBeNull();
  });
  it("describes the ssh target and finds config hosts", () => {
    const form = { ...EMPTY_ADD_FORM, method: "ssh" as const, host: "pi-lab", port: "2222" };
    expect(describeSsh(form, discovered)).toMatchObject({
      hostname: "10.0.0.4",
      username: "pat",
      fromConfig: true,
    });
    expect(describeSsh({ ...form, host: "" }, [])).toBeNull();
  });
  it("lists the real stages and flags a likely duplicate", () => {
    expect(stagesFor("t3").map((s) => s.id)).toEqual(["ssh", "t3"]);
    expect(stagesFor("link")).toHaveLength(1);
    const machines = [{ id: "1", label: "Box", isThisMac: false }];
    expect(
      findLikelyDuplicate({ ...EMPTY_ADD_FORM, method: "ssh", host: "pat@box" }, machines),
    ).toBe("Box");
    expect(
      findLikelyDuplicate({ ...EMPTY_ADD_FORM, method: "ssh", host: "other" }, machines),
    ).toBeNull();
  });
  it("points errors at the question that caused them", () => {
    expect(explainAddError("link", new Error("Enter a pairing code")).focus).toBe("code");
    expect(explainAddError("ssh", new Error("Permission denied")).focus).toBe("host");
    expect(explainAddError("link", new Error("failed to fetch")).focus).toBe("address");
  });
});
