import { TrimmedNonEmptyString, type IssueTemplate, type IssueTemplateList } from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { parse as parseYaml } from "yaml";

export const IssueTemplateNames = Schema.Union([Schema.String, Schema.Array(Schema.String)]);
export const IssueFormOption = Schema.Union([
  Schema.String,
  Schema.Struct({
    label: Schema.String,
    required: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  }),
]);
export const IssueFormField = Schema.Struct({
  type: TrimmedNonEmptyString,
  id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  render: Schema.optionalKey(Schema.NullOr(Schema.String)),
  visible: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  attributes: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        label: Schema.optionalKey(Schema.NullOr(Schema.String)),
        description: Schema.optionalKey(Schema.NullOr(Schema.String)),
        value: Schema.optionalKey(Schema.NullOr(Schema.String)),
        placeholder: Schema.optionalKey(Schema.NullOr(Schema.String)),
        render: Schema.optionalKey(Schema.NullOr(Schema.String)),
        multiple: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
        default: Schema.optionalKey(
          Schema.NullOr(Schema.Union([Schema.Int, Schema.Array(Schema.Int)])),
        ),
        options: Schema.optionalKey(Schema.NullOr(Schema.Array(IssueFormOption))),
      }),
    ),
  ),
  validations: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        required: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
        accept: Schema.optionalKey(Schema.NullOr(Schema.String)),
        is_number: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
        regex: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});
const decodeForm = Schema.decodeUnknownSync(
  Schema.Struct({
    name: TrimmedNonEmptyString,
    description: Schema.String,
    title: Schema.optionalKey(Schema.String),
    labels: Schema.optionalKey(IssueTemplateNames),
    assignees: Schema.optionalKey(IssueTemplateNames),
    body: Schema.Array(IssueFormField),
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

export function normalizeIssueTemplateNames(
  value: string | readonly string[] | null | undefined,
  maxCount?: number,
): string[] {
  const normalized = [
    ...new Set(
      (typeof value === "string" ? value.split(",") : (value ?? []))
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ];
  return maxCount === undefined ? normalized : normalized.slice(0, maxCount);
}

export function issueFormFieldMarkdown(
  field: typeof IssueFormField.Type,
  bounds?: { readonly maxOptions?: number },
): string {
  const attributes = field.attributes;
  if (field.type === "markdown") return attributes?.value ?? "";

  const heading = attributes?.label?.trim() || field.id?.trim() || field.type;
  const sections = [`### ${heading}`];
  if (attributes?.description) sections.push(attributes.description);
  if (field.validations?.required) sections.push("Required.");
  if (field.validations?.is_number) sections.push("Must be a number.");
  if (field.validations?.regex) sections.push(`Pattern: ${field.validations.regex}`);
  if (attributes?.placeholder) {
    sections.push(`Example:\n> ${attributes.placeholder.trim().replaceAll("\n", "\n> ")}`);
  }
  const render = attributes?.render ?? field.render;
  if (render) sections.push(`Format: ${render}`);
  if (field.validations?.accept) sections.push(`Accepted files: ${field.validations.accept}`);

  const rawOptions = attributes?.options ?? [];
  const options =
    bounds?.maxOptions === undefined ? rawOptions : rawOptions.slice(0, bounds.maxOptions);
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

export function flattenIssueFormBody(
  fields: readonly (typeof IssueFormField.Type)[],
  bounds?: {
    readonly maxFields?: number;
    readonly maxOptions?: number;
    readonly maxLength?: number;
  },
): string {
  const limited = bounds?.maxFields === undefined ? fields : fields.slice(0, bounds.maxFields);
  const body = limited
    .map((field) =>
      issueFormFieldMarkdown(
        field,
        bounds?.maxOptions === undefined ? undefined : { maxOptions: bounds.maxOptions },
      ),
    )
    .filter(Boolean)
    .join("\n\n");
  return bounds?.maxLength === undefined ? body : body.slice(0, bounds.maxLength);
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
      labels: normalizeIssueTemplateNames(
        template.labels?.nodes?.flatMap((node) => node?.name ?? []),
      ),
      assignees: normalizeIssueTemplateNames(
        template.assignees.nodes?.flatMap((node) => node?.login ?? []),
      ),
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
        body: flattenIssueFormBody(form.body),
        labels: normalizeIssueTemplateNames(form.labels),
        assignees: normalizeIssueTemplateNames(form.assignees),
      });
    } catch {
      // One invalid issue form should not prevent opening other templates.
    }
  }
  return { templates: [...templates.values()], blankIssuesEnabled };
}
