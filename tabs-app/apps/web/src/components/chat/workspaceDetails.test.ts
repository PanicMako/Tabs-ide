import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import {
  ClientSettingsPatch,
  ClientSettingsSchema,
  DEFAULT_CLIENT_SETTINGS,
} from "@tabs/contracts/settings";

import {
  isDefaultWorkspaceDetails,
  migrateWorkspaceDetailItems,
  RESET_WORKSPACE_DETAILS,
  resolveWorkspaceDetailsVisibility,
  setWorkspaceDetailItem,
  WORKSPACE_DETAILS,
} from "./workspaceDetails";

const decode = Schema.decodeUnknownSync(ClientSettingsSchema);
const encode = Schema.encodeSync(ClientSettingsSchema);

describe("workspace details", () => {
  it("shows standard details and hides usage and context by default", () => {
    const visibility = resolveWorkspaceDetailsVisibility(DEFAULT_CLIENT_SETTINGS);
    expect(Object.entries(visibility).filter(([, visible]) => !visible)).toEqual([
      ["usage", false],
      ["context", false],
    ]);
    expect(isDefaultWorkspaceDetails(visibility)).toBe(true);
  });

  it("uses the retired Labs preference unless an item was explicitly set", () => {
    const previous = {
      threadDetailsUsageEnabled: true,
      threadDetailsItems: { usage: false, sideChats: false, unknown: true },
    };
    const settings = decode(previous);
    expect(encode(settings)).toMatchObject(previous);
    expect(Schema.decodeUnknownSync(ClientSettingsPatch)(previous)).toEqual(previous);
    expect(resolveWorkspaceDetailsVisibility(settings)).toMatchObject({
      usage: false,
      context: true,
      sideChats: false,
      lineage: true,
    });
    expect(isDefaultWorkspaceDetails(resolveWorkspaceDetailsVisibility(settings))).toBe(false);

    const resetSettings = decode({ ...previous, ...RESET_WORKSPACE_DETAILS });
    expect(isDefaultWorkspaceDetails(resolveWorkspaceDetailsVisibility(resetSettings))).toBe(true);
  });

  it("stores only overrides and keeps other saved choices", () => {
    const item = WORKSPACE_DETAILS.find(({ id }) => id === "usage")!;
    const settings = decode({
      threadDetailsUsageEnabled: true,
      threadDetailsItems: { context: false },
    });
    const hidden = setWorkspaceDetailItem(settings, item, false);
    expect(hidden).toEqual({ context: false, usage: false });
    expect(setWorkspaceDetailItem({ ...settings, threadDetailsItems: hidden }, item, true)).toEqual(
      {
        context: false,
      },
    );
  });

  it("ignores malformed legacy data and favors the saved per-item settings", () => {
    expect(
      migrateWorkspaceDetailItems(DEFAULT_CLIENT_SETTINGS, { state: { hidden: "" } }),
    ).toBeUndefined();
    expect(
      migrateWorkspaceDetailItems(
        { ...DEFAULT_CLIENT_SETTINGS, ...RESET_WORKSPACE_DETAILS },
        { state: { hidden: ["automations"] } },
      ),
    ).toEqual({});
  });
});
