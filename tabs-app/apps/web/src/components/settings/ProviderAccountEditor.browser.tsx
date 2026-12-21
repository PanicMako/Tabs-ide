import "~/index.css";
import { DEFAULT_SERVER_SETTINGS, EnvironmentId, type ServerConfig } from "@tabs/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ProviderAccountEditButton } from "./ProviderAccountEditor";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  current: vi.fn(),
  mutateProviderInstance: vi.fn(),
  publish: vi.fn(),
  close: vi.fn(),
}));
vi.mock("./providerSetupConnection", () => ({
  bindProviderSetup: () => ({
    id: "office",
    primary: false,
    read: mocks.read,
    current: mocks.current,
    server: () => mocks,
    onDisconnect: (cb: () => void) => {
      mocks.close.mockImplementation(cb);
      return () => mocks.close.mockReset();
    },
  }),
}));
const button = (name: string) => page.getByRole("button", { name, exact: true });
const field = (name: string) => page.getByLabelText(name, { exact: true });
const select = async (name: string, option: string) => {
  await field(name).click();
  await page.getByRole("option", { name: option, exact: true }).click();
};
const config = (driver: string, settings: unknown = {}, version = "current") =>
  ({
    environment: { environmentId: EnvironmentId.make("office"), label: "Office" },
    canManageProviders: true,
    providers: [
      {
        instanceId: "work",
        driver,
        auth: {},
        models: [
          {
            slug: "studio/main",
            name: "Main",
            isCustom: false,
            capabilities: {
              optionDescriptors: [
                { id: "thinking", type: "boolean", label: "Thinking", currentValue: true },
                {
                  id: "level",
                  type: "select",
                  label: "Level",
                  currentValue: "one",
                  options: [
                    { id: "one", label: "One" },
                    { id: "two", label: "Two" },
                  ],
                },
              ],
            },
          },
        ],
      },
    ],
    providerAccountVersions: { work: version },
    managedPolicy: {
      organization: "Studio",
      limits: {
        providers: {
          lockedInstanceFields: { [driver]: ["config.binaryPath", "environment.LOCKED"] },
        },
      },
    },
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        work: {
          driver,
          displayName: "Work",
          enabled: true,
          config: { binaryPath: "/managed/hidden", ...(settings as object) },
          environment: [
            { name: "LOCKED", value: "hidden-by-policy", sensitive: false },
            { name: "TOKEN", value: "", sensitive: true, valueRedacted: true },
            {
              name: "KEY",
              value: { provider: "other", reference: "op://vault/item/key" },
              sensitive: true,
            },
          ],
        },
      },
      secretProviders: {
        first: { kind: "one_password", label: "Personal", config: {} },
        other: { kind: "one_password", label: "Team", config: {} },
      },
    },
  }) as unknown as ServerConfig;
async function open(driver: string, initial: unknown = {}) {
  const snapshot = config(driver, initial);
  mocks.current.mockReturnValue(true);
  mocks.read.mockResolvedValue(snapshot);
  mocks.mutateProviderInstance.mockResolvedValue(snapshot.settings);
  const view = await render(
    <ProviderAccountEditButton
      config={snapshot}
      driver={driver}
      name="Work"
      id="work"
      onConfig={mocks.publish}
    />,
  );
  await button("Edit Work").click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  return view;
}
afterEach(() => vi.resetAllMocks());

it("submits changed fields only, keeping vault identity, locked fields and masked values intact", async () => {
  const view = await open("codex", { shadowHomePath: "/home/work", future: true });
  try {
    expect(document.body.innerText).toContain("Office");
    expect(document.body.innerHTML).not.toContain("/managed/hidden");
    await field("Account name").fill("Team");
    await button("Green for Work").click();
    await field("Launch arguments").fill("--verbose");
    await page.getByRole("tab", { name: /Variables/ }).click();
    expect(document.body.innerHTML).not.toContain("hidden-by-policy");
    await expect.element(field("Variable name 2")).toHaveAttribute("readonly");
    await expect.element(field("Value for TOKEN")).toHaveAttribute("type", "password");
    await expect.element(field("Source for KEY")).toHaveTextContent("Team");
    await button("Add variable").click();
    await field("Variable name 4").fill("NOTE");
    await field("Value for NOTE").fill("secret");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => mocks.publish.mock.calls.length).toBe(1);
    expect(mocks.mutateProviderInstance).toHaveBeenCalledExactlyOnceWith({
      operation: "edit",
      target: "instance",
      version: "current",
      instanceId: "work",
      driver: "codex",
      changes: {
        displayName: "Team",
        accentColor: "#2f9e6e",
        config: { launchArgs: "--verbose" },
        environment: [
          { name: "TOKEN", value: "", sensitive: true, valueRedacted: true },
          {
            name: "KEY",
            value: { provider: "other", reference: "op://vault/item/key" },
            sensitive: true,
          },
          { name: "NOTE", value: "secret", sensitive: true },
        ],
      },
    });
  } finally {
    await view.unmount();
  }
});
it("keeps literal arguments intact and rejects a stale revision", async () => {
  const view = await open("acpRegistry", {
    source: "local",
    commandPath: "/bin/agent",
    commandArgs: ["one two", ""],
  });
  try {
    await expect.element(field("Argument 1")).toHaveValue("one two");
    await field("Argument 2").fill("last");
    mocks.read.mockResolvedValueOnce(config("acpRegistry", {}, "later"));
    await button("Save changes").click();
    await expect.element(page.getByRole("alert")).toHaveTextContent("changed elsewhere");
    expect(mocks.mutateProviderInstance).not.toHaveBeenCalled();
    mocks.close();
    await expect.element(button("Save changes")).toBeDisabled();
    await button("Cancel").click();
    expect(mocks.publish).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
it("requires a project and location for Enterprise and accepts a separate vault for Agent Platform", async () => {
  const view = await open("antigravity");
  try {
    await expect.element(field("Sign-in method")).toHaveTextContent("Google account");
    await select("Sign-in method", "Gemini Enterprise");
    await field("GCP project").fill("test");
    await expect.element(button("Save changes")).toBeDisabled();
    await field("GCP location").fill("us-east1");
    await expect.element(button("Save changes")).toBeEnabled();
    await field("GCP project").fill("");
    await select("Sign-in method", "Gemini API key");
    await expect.element(button("Save changes")).toBeDisabled();
    await select("Sign-in method", "Agent Platform (Vertex AI)");
    await expect.element(button("Save changes")).toBeDisabled();
    await select("API key source", "Team");
    await field("API key reference").fill("op://studio/item/field");
    await button("Save changes").click();
    await expect.poll(() => mocks.mutateProviderInstance.mock.calls.length).toBe(1);
    expect(mocks.mutateProviderInstance.mock.calls[0]?.[0].changes.config).toMatchObject({
      authMethod: "agent-platform",
      apiKey: { provider: "other", reference: "op://studio/item/field" },
    });
  } finally {
    await view.unmount();
  }
});
it("keeps saved keys out of the DOM and makes address changes explicit", async () => {
  const view = await open("openrouter", { apiKey: "do-not-display", baseUrl: "https://one.test" });
  try {
    expect(document.body.innerHTML).not.toContain("do-not-display");
    await field("Base URL").fill("https://two.test");
    await expect.element(page.getByRole("status")).toHaveTextContent("clears");
    await button("Replace").click();
    await expect.element(field("API key")).toHaveValue("");
    await expect.element(button("Save changes")).toBeDisabled();
    await field("API key").fill("replacement");
    await button("Cancel").click();
    expect(mocks.mutateProviderInstance).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("keeps an unpublished variable in its row across refreshes and ignores a cleared row", async () => {
  const view = await open("codex");
  try {
    await page.getByRole("tab", { name: /Variables/ }).click();
    await button("Add variable").click();
    await field("Variable name 4").fill("123");
    await expect.element(field("Variable name 4")).toHaveAttribute("aria-invalid", "true");
    await field("Variable name 4").fill("");
    await expect.element(field("Variable name 4")).toHaveAttribute("aria-invalid", "false");
    await field("Value for TOKEN").fill("new-value");
    const refreshed = config("codex", {}, "changed");
    const next = {
      ...refreshed,
      settings: {
        ...refreshed.settings,
        providerInstances: {
          work: {
            driver: "codex",
            displayName: "Work",
            environment: [{ name: "TOKEN", value: "", valueRedacted: true, sensitive: true }],
          },
        },
      },
    } as unknown as ServerConfig;
    await view.rerender(
      <ProviderAccountEditButton
        config={next}
        driver="codex"
        id="work"
        name="Work"
        onConfig={mocks.publish}
      />,
    );
    await expect.element(field("Value for TOKEN")).toHaveValue("new-value");
    await expect.element(button("Save changes")).toBeEnabled();
    mocks.read.mockResolvedValue(next);
    await button("Save changes").click();
    await expect.element(page.getByRole("alert")).toHaveTextContent("changed elsewhere");
    expect(mocks.mutateProviderInstance).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

const modelsTab = () => page.getByRole("tab", { name: "Models", exact: true }).click();

it("copies options on the chosen machine, preserves a draft across tabs and submits one checked edit", async () => {
  const view = await open("claudeAgent", { customModels: ["early"] });
  try {
    await modelsTab();
    await button("Add model").click();
    await field("Model ID").fill(" studio/main ");
    await expect.element(page.getByRole("alert")).toHaveTextContent("built in");
    await expect.element(field("Model ID")).toHaveAttribute("aria-invalid", "true");
    expect(field("Model ID").element().getAttribute("aria-describedby")).toBe(
      page.getByRole("alert").element().id,
    );
    await field("Model ID").fill("early");
    await expect.element(button("Save changes")).toBeDisabled();
    await field("Model ID").fill(" studio/other ");
    await field("Model display name").fill("  Other  ");
    await select("Copy options from a built-in model", "Main");
    const toggle = page.getByRole("switch", { name: "Option 1 on by default" });
    await expect.element(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await button("Option 2 choice 2 default").click();
    await expect
      .element(button("Option 2 choice 1 default"))
      .toHaveAttribute("aria-pressed", "false");
    await page.getByRole("tab", { name: "Connection" }).click();
    await modelsTab();
    await expect.element(field("Model ID")).toHaveValue(" studio/other ");
    await expect
      .element(button("Option 2 choice 2 default"))
      .toHaveAttribute("aria-pressed", "true");
    await button("Save changes").click();
    await expect.poll(() => mocks.publish.mock.calls.length).toBe(1);
    expect(mocks.mutateProviderInstance).toHaveBeenCalledExactlyOnceWith({
      operation: "edit",
      instanceId: "work",
      driver: "claudeAgent",
      version: "current",
      target: "instance",
      changes: {
        config: {
          customModels: [
            "early",
            {
              slug: "studio/other",
              name: "Other",
              capabilities: expect.objectContaining({
                optionDescriptors: [
                  { id: "thinking", type: "boolean", label: "Thinking", currentValue: false },
                  {
                    id: "level",
                    type: "select",
                    label: "Level",
                    currentValue: "two",
                    options: [
                      { id: "one", label: "One" },
                      { id: "two", label: "Two", isDefault: true },
                    ],
                  },
                ],
              }),
            },
          ],
        },
      },
    });
  } finally {
    await view.unmount();
  }
});

it("filters by ID, resets a built-in name and can undo the removal before saving", async () => {
  const view = await open("codex", {
    customModels: [{ slug: "studio/main", name: "Workhorse" }, "lab"],
  });
  try {
    await modelsTab();
    await field("Filter account models").fill("STUDIO/");
    await userEvent.keyboard("{Enter}");
    await expect.element(field("Model ID")).toHaveAttribute("readonly");
    await expect.element(field("Model display name")).toHaveValue("Workhorse");
    expect(button("Custom option").query()).toBeNull();
    await button("Reset name").click();
    await button("Undo").click();
    await expect.element(button("Save changes")).toBeDisabled();
    await button("Reset name").click();
    await button("Save changes").click();
    await expect.poll(() => mocks.publish.mock.calls.length).toBe(1);
    expect(mocks.mutateProviderInstance.mock.calls[0]?.[0].changes).toEqual({
      config: { customModels: ["lab"] },
    });
  } finally {
    await view.unmount();
  }
});

it("validates new options, handles Escape inside the list and holds an edit on conflict", async () => {
  const view = await open("codex", { customModels: ["mini"] });
  try {
    await modelsTab();
    await field("Filter account models").fill("none");
    await userEvent.keyboard("{Escape}");
    await expect.element(field("Filter account models")).toHaveValue("");
    await button("Edit model mini").click();
    await button("Custom option").click();
    await expect.element(button("Save changes")).toBeDisabled();
    await field("Option 1 ID").fill("sample");
    await field("Option 1 label").fill("Sample");
    await button("Add choice to option 1").click();
    await field("Option 1 choice 1 value").fill("x");
    await expect.element(button("Save changes")).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await expect.element(button("Edit model mini")).toBeVisible();
    await button("Edit model mini").click();
    await button("Reasoning").click();
    await field("Model display name").fill("Small");
    mocks.read.mockResolvedValueOnce(config("codex", {}, "elsewhere"));
    await button("Save changes").click();
    await expect.element(page.getByRole("alert")).toHaveTextContent("changed elsewhere");
    await expect.element(field("Model display name")).toHaveValue("Small");
    expect(mocks.mutateProviderInstance).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("does not offer model editing for the managed ChatGPT catalog", async () => {
  const view = await open("codex", { setupMode: "managed" });
  try {
    expect(page.getByRole("tab", { name: "Models" }).query()).toBeNull();
  } finally {
    await view.unmount();
  }
});

it("keeps RTL labels, retries a failed save with Enter, and only writes the edited account", async () => {
  const view = await open("codex", { customModels: [{ slug: "model", name: "Étoile" }] });
  try {
    await modelsTab();
    await field("Filter account models").fill("E\u0301TOILE");
    await button("Edit model model").click();
    await field("Model display name").fill("نجم");
    await expect.element(field("Model display name")).toHaveAttribute("dir", "auto");
    await button("Speed").click();
    await expect.element(field("Option 1 label")).toHaveAttribute("dir", "auto");
    await expect.element(field("Option 1 choice 1 label")).toHaveAttribute("dir", "auto");
    await field("Option 1 label").fill("سرعة");
    mocks.mutateProviderInstance.mockRejectedValueOnce(new Error("not sent"));
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("alert")).toHaveTextContent("Could not confirm");
    await expect.element(field("Model display name")).toHaveValue("نجم");
    await button("Save changes").click();
    await expect.poll(() => mocks.publish.mock.calls.length).toBe(1);
    expect(mocks.mutateProviderInstance.mock.calls[1]).toEqual(
      mocks.mutateProviderInstance.mock.calls[0],
    );
  } finally {
    await view.unmount();
  }
});

it("does not submit unrelated account edits from model inputs", async () => {
  const view = await open("codex");
  try {
    await field("Account name").fill("Pending");
    await modelsTab();
    await button("Add model").click();
    await field("Model ID").fill("studio/new");
    await userEvent.keyboard("{Enter}");
    await expect.element(button("Save changes")).toBeEnabled();
    expect(mocks.mutateProviderInstance).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
