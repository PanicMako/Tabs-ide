import { TrimmedNonEmptyString, type IssueTemplate, type IssueTemplateList } from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { parse as parseYaml } from "yaml";

const Names = Schema.Union([Schema.String, Schema.Array(Schema.String)]);
const FormOption = Schema.Union([
  Schema.String,
  Schema.Struct({ label: Schema.String, required: Schema.optionalKey(Schema.Boolean) }),
]);
const FormField = Schema.Struct({
  type: Schema.String,
  id: Schema.optionalKey(Schema.String),
  attributes: Schema.optionalKey(
    Schema.Struct({
      label: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
      value: Schema.optionalKey(Schema.String),
      placeholder: Schema.optionalKey(Schema.String),
      render: Schema.optionalKey(Schema.String),
      multiple: Schema.optionalKey(Schema.Boolean),
      default: Schema.optionalKey(Schema.Union([Schema.Int, Schema.Array(Schema.Int)])),
      options: Schema.optionalKey(Schema.Array(FormOption)),
    }),
  ),
  validations: Schema.optionalKey(
    Schema.Struct({
      required: Schema.optionalKey(Schema.Boolean),
      accept: Schema.optionalKey(Schema.String),
    }),
  ),
});
const decodeForm = Schema.decodeUnknownSync(
  Schema.Struct({
    name: TrimmedNonEmptyString,
    description: Schema.String,
    title: Schema.optionalKey(Schema.String),
    labels: Schema.optionalKey(Names),
    assignees: Schema.optionalKey(Names),
    body: Schema.Array(FormField),
  }),
);
const decodeConfig = Schema.decodeUnknownSync(
  Schema.Struct({ blank_issues_enabled: Schema.optionalKey(Schema.Boolean) }),
);

type GitHubTemplate = {
  filename: string;
  name: string;
  about: string | null;
  title: string | null;
  body: string | null;
  labels: { nodes: Array<{ name: string } | null> | null } | null;
  assignees: { nodes: Array<{ login: string } | null> | null };
};

export interface GitHubTemplateRepository {
  issueTemplates: GitHubTemplate[] | null;
  templateDirectory: {
    entries?: Array<{
      name: string;
      object: { text?: string | null; isTruncated?: boolean } | null;
    }> | null;
  } | null;
}

export const ISSUE_TEMPLATES_QUERY = `query TabsIssueTemplates($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    templateDirectory: object(expression: "HEAD:.github/ISSUE_TEMPLATE") {
      __typename
      ... on Tree {
        entries { name object { __typename ... on Blob { text isTruncated } } }
      }
    }
    issueTemplates {
      filename name about title body
      assignees(first: 25) { nodes { login } }
      labels(first: 50) { nodes { name } }
    }
  }
}`;

function names(value: string | readonly string[] | undefined): string[] {
  return (typeof value === "string" ? value.split(",") : (value ?? []))
    .map((name) => name.trim())
    .filter(Boolean);
}

function fieldMarkdown(field: typeof FormField.Type): string {
  const attributes = field.attributes;
  if (field.type === "markdown") return attributes?.value ?? "";

  const sections = [`### ${attributes?.label ?? field.id ?? field.type}`];
  if (attributes?.description) sections.push(attributes.description);
  if (field.validations?.required) sections.push("Required.");
  if (attributes?.placeholder) {
    sections.push(`Example:\n> ${attributes.placeholder.trim().replaceAll("\n", "\n> ")}`);
  }
  if (attributes?.render) sections.push(`Format: ${attributes.render}`);
  if (field.validations?.accept) sections.push(`Accepted files: ${field.validations.accept}`);

  const options = attributes?.options ?? [];
  if (field.type === "checkboxes") {
    sections.push(
      options
        .map((option) =>
          typeof option === "string"
            ? `- [ ] ${option}`
            : `- [ ] ${option.label}${option.required ? " (required)" : ""}`,
        )
        .join("\n"),
    );
  } else if (field.type === "dropdown") {
    const defaults = attributes?.default;
    const defaultIndices = typeof defaults === "number" ? [defaults] : (defaults ?? []);
    sections.push(attributes?.multiple ? "Choose one or more:" : "Choose one:");
    sections.push(
      options
        .map((option, index) => {
          const label = typeof option === "string" ? option : option.label;
          return `- ${label}${defaultIndices.includes(index) ? " (default)" : ""}`;
        })
        .join("\n"),
    );
  }
  if (attributes?.value) sections.push(attributes.value);
  return sections.filter(Boolean).join("\n\n");
}

export function readGitHubIssueTemplates(repository: GitHubTemplateRepository): IssueTemplateList {
  const templates = new Map<string, IssueTemplate>();
  for (const template of repository.issueTemplates ?? []) {
    const key = template.filename.trim();
    const name = template.name.trim();
    if (!key || !name) continue;
    templates.set(key.slice(key.lastIndexOf("/") + 1), {
      key,
      name,
      about: template.about ?? "",
      title: template.title ?? "",
      body: template.body ?? "",
      labels: names(template.labels?.nodes?.flatMap((node) => node?.name ?? [])),
      assignees: names(template.assignees.nodes?.flatMap((node) => node?.login ?? [])),
    });
  }

  let blankIssuesEnabled = true;
  for (const { name, object } of repository.templateDirectory?.entries ?? []) {
    if (!/\.ya?ml$/i.test(name)) continue;
    if (object?.isTruncated || typeof object?.text !== "string") {
      throw new Error("GitHub returned incomplete issue template contents.");
    }
    const document = object.text;
    if (/^config\.ya?ml$/i.test(name)) {
      try {
        blankIssuesEnabled = decodeConfig(parseYaml(document) ?? {}).blank_issues_enabled ?? true;
      } catch {
        throw new Error("The repository has an unreadable issue template configuration.");
      }
      continue;
    }
    try {
      const form = decodeForm(parseYaml(document));
      templates.set(name, {
        key: name,
        name: form.name,
        about: form.description,
        title: form.title ?? "",
        body: form.body.map(fieldMarkdown).filter(Boolean).join("\n\n"),
        labels: names(form.labels),
        assignees: names(form.assignees),
      });
    } catch {
      // One invalid issue form should not prevent opening other templates.
    }
  }
  return { templates: [...templates.values()], blankIssuesEnabled };
}
