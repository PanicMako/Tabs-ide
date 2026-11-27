import { posix } from "node:path";
import { RuntimeMode, type ManagedPolicyDocument } from "@tabs/contracts";

import { macPreferencesPath, windowsPolicySource } from "./ManagedPolicy.ts";

const registryKey = windowsPolicySource.slice("HKLM\\".length);
const preferencesDomain = posix.basename(macPreferencesPath, ".plist");

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\r", "&#13;");
}

type Control =
  | {
      readonly kind: "text";
      readonly value: string;
      readonly label: string;
      readonly required?: true;
      readonly json?: true;
    }
  | { readonly kind: "runtimeMode"; readonly value: "MaxRuntimeMode"; readonly label: string };

interface WindowsPolicy {
  readonly id: string;
  readonly title: string;
  readonly help: string;
  readonly controls: readonly Control[];
}

const windowsPolicies: readonly WindowsPolicy[] = [
  {
    id: "Organization",
    title: "Organization",
    help: "Set the organization name Tabs displays for managed settings. An organization is required when using individual policies. The support URL is optional and must start with http:// or https://.",
    controls: [
      { kind: "text", value: "Organization", label: "Organization name", required: true },
      { kind: "text", value: "SupportUrl", label: "Support URL (optional)" },
    ],
  },
  {
    id: "Settings",
    title: "Managed settings (JSON)",
    help: 'Enter the settings object of a Tabs policy as JSON. Each entry has a value and a locked flag. For example, {"enableAgentBrowserAccess":{"value":false,"locked":true}}. Use "tabs policy settings" to list supported settings and "tabs policy check" to validate the full document.',
    controls: [
      { kind: "text", value: "Settings", label: "Settings JSON", required: true, json: true },
    ],
  },
  {
    id: "MaxRuntimeMode",
    title: "Broadest permission mode",
    help: "Set the broadest permission mode an agent thread may use. A thread above this limit must switch to an allowed mode before running another turn. Disabled or Not Configured leaves permission modes unrestricted by this policy.",
    controls: [{ kind: "runtimeMode", value: "MaxRuntimeMode", label: "Broadest permission mode" }],
  },
  {
    id: "Policy",
    title: "Complete Tabs policy (JSON)",
    help: 'Enter the entire version 1 Tabs policy as JSON, including schemaVersion and organization. Validate it with "tabs policy check" before deployment. Leave every other Tabs Group Policy setting Not Configured when using this policy.',
    controls: [{ kind: "text", value: "Policy", label: "Policy JSON", required: true, json: true }],
  },
];

const modeLabels: Record<RuntimeMode, string> = {
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

function admxControl(control: Control): string {
  const value = control.value;
  if (control.kind === "text") {
    const required = control.required ? ' required="true"' : "";
    const maxLength = control.json ? ' maxLength="32767"' : "";
    return `<text id="${value}" valueName="${value}"${required}${maxLength} />`;
  }
  return [
    `<enum id="${value}" valueName="${value}" required="true">`,
    ...RuntimeMode.literals.map(
      (mode) =>
        `  <item displayName="$(string.${value}_${mode})"><value><string>${mode}</string></value></item>`,
    ),
    "</enum>",
  ].join("\n        ");
}

export function windowsAdmx(): string {
  const definitions = windowsPolicies.map(
    ({
      id,
      controls,
    }) => `    <policy name="${id}" class="Machine" displayName="$(string.${id})" explainText="$(string.${id}_Help)" key="${registryKey}" presentation="$(presentation.${id})">
      <parentCategory ref="Tabs" />
      <supportedOn ref="SUPPORTED_Tabs" />
      <elements>
        ${controls.map(admxControl).join("\n        ")}
      </elements>
    </policy>`,
  );
  return `<?xml version="1.0" encoding="utf-8"?>
<policyDefinitions revision="1.0" schemaVersion="1.0" xmlns="http://schemas.microsoft.com/GroupPolicy/2006/07/PolicyDefinitions">
  <policyNamespaces>
    <target prefix="tabs" namespace="Tabs.Policies.Tabs" />
  </policyNamespaces>
  <resources minRequiredRevision="1.0" />
  <supportedOn>
    <definitions>
      <definition name="SUPPORTED_Tabs" displayName="$(string.SUPPORTED_Tabs)" />
    </definitions>
  </supportedOn>
  <categories>
    <category name="Tabs" displayName="$(string.Tabs)" />
  </categories>
  <policies>
${definitions.join("\n")}
  </policies>
</policyDefinitions>
`;
}

function admlControl(control: Control): string {
  const label = escapeXml(control.label);
  return control.kind === "text"
    ? `<textBox refId="${control.value}"><label>${label}</label></textBox>`
    : `<dropdownList refId="${control.value}" noSort="true">${label}</dropdownList>`;
}

export function windowsAdml(): string {
  const strings: ReadonlyArray<readonly [string, string]> = [
    ["Tabs", "Tabs"],
    ["SUPPORTED_Tabs", "Tabs with managed policy support"],
    ...windowsPolicies.flatMap(
      ({ id, title, help }) =>
        [
          [id, title],
          [`${id}_Help`, help],
        ] as const,
    ),
    ...RuntimeMode.literals.map((mode) => [`MaxRuntimeMode_${mode}`, modeLabels[mode]] as const),
  ];
  const presentations = windowsPolicies.map(
    ({ id, controls }) => `      <presentation id="${id}">
        ${controls.map(admlControl).join("\n        ")}
      </presentation>`,
  );
  return `<?xml version="1.0" encoding="utf-8"?>
<policyDefinitionResources revision="1.0" schemaVersion="1.0" xmlns="http://schemas.microsoft.com/GroupPolicy/2006/07/PolicyDefinitions">
  <displayName>Tabs</displayName>
  <description>Machine policies for Tabs</description>
  <resources>
    <stringTable>
${strings.map(([id, value]) => `      <string id="${id}">${escapeXml(value)}</string>`).join("\n")}
    </stringTable>
    <presentationTable>
${presentations.join("\n")}
    </presentationTable>
  </resources>
</policyDefinitionResources>
`;
}

// JSON policy values are compatible with plists except for null and characters XML 1.0 excludes.
function unrepresentablePath(value: unknown, path: string): string | undefined {
  if (
    value === null ||
    (typeof value === "string" && !isXmlText(value)) ||
    (typeof value === "number" && !Number.isFinite(value))
  ) {
    return path;
  }
  if (typeof value !== "object") return undefined;
  for (const [key, item] of Object.entries(value)) {
    if (!isXmlText(key)) return path;
    const found = unrepresentablePath(item, path ? `${path}.${key}` : key);
    if (found !== undefined) return found;
  }
  return undefined;
}

function isXmlText(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (
      code === 9 ||
      code === 10 ||
      code === 13 ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      code >= 0x10000
    )
      continue;
    return false;
  }
  return true;
}

function plistValue(value: unknown, indent = ""): string {
  const inner = `${indent}  `;
  if (typeof value === "string") return `${indent}<string>${escapeXml(value)}</string>`;
  if (typeof value === "boolean") return `${indent}<${value}/>`;
  if (typeof value === "number") {
    const tag = Number.isSafeInteger(value) ? "integer" : "real";
    return `${indent}<${tag}>${value}</${tag}>`;
  }
  if (Array.isArray(value)) {
    return `${indent}<array>\n${value.map((item) => plistValue(item, inner)).join("\n")}\n${indent}</array>`;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  return `${indent}<dict>\n${entries
    .map(([key, item]) => `${inner}<key>${escapeXml(key)}</key>\n${plistValue(item, inner)}`)
    .join("\n")}\n${indent}</dict>`;
}

export function macosProfile(
  document: ManagedPolicyDocument,
  uuids: { readonly profile: string; readonly payload: string },
): { readonly profile: string } | { readonly reason: string } {
  const invalid = unrepresentablePath(document, "");
  if (invalid !== undefined) {
    return {
      reason: `The macOS profile cannot represent the value at "${invalid || "policy"}". Use a JSON policy file for this document.`,
    };
  }

  const identifier = `${preferencesDomain}.policy`;
  const profile = {
    PayloadContent: [
      {
        PayloadContent: {
          [preferencesDomain]: { Forced: [{ mcx_preference_settings: document }] },
        },
        PayloadDisplayName: "Tabs managed preferences",
        PayloadIdentifier: `${identifier}.preferences`,
        PayloadType: "com.apple.ManagedClient.preferences",
        PayloadUUID: uuids.payload,
        PayloadVersion: 1,
      },
    ],
    PayloadDescription: "Configures Tabs for every user on this Mac.",
    PayloadDisplayName: `Tabs policy for ${document.organization}`,
    PayloadIdentifier: identifier,
    PayloadOrganization: document.organization,
    PayloadScope: "System",
    PayloadType: "Configuration",
    PayloadUUID: uuids.profile,
    PayloadVersion: 1,
  };
  return {
    profile: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${plistValue(profile)}
</plist>
`,
  };
}
