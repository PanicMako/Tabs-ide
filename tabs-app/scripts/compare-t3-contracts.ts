// Compare declared integration points in a local upstream snapshot and the Tabs checkout.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

function declarations(root: string, filename: string, packageName = "contracts") {
  const file = resolve(root, "packages", packageName, "src", filename);
  const result = new Map<string, ts.Expression>();
  if (!existsSync(file)) return result;
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer)
        result.set(declaration.name.text, declaration.initializer);
    }
  }
  return result;
}

function unwrap(expression: ts.Expression): ts.Expression {
  return ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isParenthesizedExpression(expression)
    ? unwrap(expression.expression)
    : expression;
}

function properties(expression: ts.Expression | undefined) {
  if (!expression) throw new Error("Expected a declaration in the contracts snapshot.");
  const node = unwrap(expression);
  if (!ts.isObjectLiteralExpression(node)) throw new Error("Expected an object literal.");
  return node.properties.filter(ts.isPropertyAssignment);
}

function structFields(expression: ts.Expression | undefined) {
  if (!expression || !ts.isCallExpression(expression))
    throw new Error("Expected a settings schema.");
  return new Map(
    properties(expression.arguments[0]).map((field) => [field.name.getText(), field.initializer]),
  );
}

function scalarDefaults(fields: ReadonlyMap<string, ts.Expression>): Map<string, string> {
  const values = new Map<string, string>();
  for (const [name, schema] of fields) {
    if (
      !ts.isCallExpression(schema) ||
      !ts.isPropertyAccessExpression(schema.expression) ||
      schema.expression.name.text !== "pipe"
    )
      continue;
    const defaultCall = schema.arguments.find(
      (arg): arg is ts.CallExpression =>
        ts.isCallExpression(arg) && arg.expression.getText() === "Schema.withDecodingDefault",
    );
    const effect = defaultCall?.arguments[0];
    if (!effect || !ts.isCallExpression(effect) || effect.expression.getText() !== "Effect.succeed")
      continue;
    const literal = effect.arguments[0];
    if (!literal) continue;
    if (ts.isStringLiteral(literal)) values.set(name, JSON.stringify(literal.text));
    if (ts.isNumericLiteral(literal)) values.set(name, String(Number(literal.text)));
    if (
      literal.kind === ts.SyntaxKind.TrueKeyword ||
      literal.kind === ts.SyntaxKind.FalseKeyword ||
      literal.kind === ts.SyntaxKind.NullKeyword
    )
      values.set(name, literal.getText());
  }
  return values;
}

function literalKeybindings(root: string): Map<string, string[]> {
  const expression = declarations(root, "keybindings.ts", "shared").get("DEFAULT_KEYBINDINGS");
  const rows = new Map<string, string[]>();
  if (!expression) return rows;
  const array = unwrap(expression);
  if (!ts.isArrayLiteralExpression(array)) throw new Error("Expected default keybinding rules.");
  for (const entry of array.elements) {
    if (!ts.isObjectLiteralExpression(entry)) continue;
    const fields = new Map(
      properties(entry).map((field) => [field.name.getText(), field.initializer]),
    );
    const command = fields.get("command");
    const key = fields.get("key");
    const when = fields.get("when");
    if (
      !command ||
      !ts.isStringLiteral(command) ||
      !key ||
      !ts.isStringLiteral(key) ||
      (when && !ts.isStringLiteral(when))
    )
      continue;
    const bindings = rows.get(command.text) ?? [];
    bindings.push(when ? `${key.text} when ${when.text}` : key.text);
    rows.set(command.text, bindings);
  }
  return rows;
}

function inventory(root: string) {
  const methods = new Set<string>();
  for (const file of [
    "rpc.ts",
    "orchestrationV2.ts",
    "ws.ts",
    "orchestration.ts",
    "testingRpc.ts",
  ]) {
    for (const [name, expression] of declarations(root, file)) {
      if (!/(?:^|_)WS_METHODS$/.test(name)) continue;
      for (const field of properties(expression)) {
        if (ts.isStringLiteral(field.initializer)) methods.add(field.initializer.text);
      }
    }
  }
  const keyboard = declarations(root, "keybindings.ts");
  const commands = new Set<string>();
  function collectCommands(expression: ts.Expression | undefined) {
    if (!expression) throw new Error("Missing a static keyboard command list.");
    const node = unwrap(expression);
    if (!ts.isArrayLiteralExpression(node))
      throw new Error("Expected a static keyboard command list.");
    for (const entry of node.elements) {
      if (ts.isStringLiteral(entry)) commands.add(entry.text);
      else if (ts.isSpreadElement(entry) && ts.isIdentifier(entry.expression))
        collectCommands(keyboard.get(entry.expression.text));
      else throw new Error(`Unsupported keyboard command entry: ${entry.getText()}`);
    }
  }
  collectCommands(keyboard.get("STATIC_KEYBINDING_COMMANDS"));
  const orchestration = declarations(root, "orchestrationV2.ts").get("OrchestrationV2Command");
  const variants = new Set<string>();
  function collectVariants(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText() === "type") {
      const value = node.initializer;
      if (
        ts.isCallExpression(value) &&
        value.expression.getText() === "Schema.Literal" &&
        value.arguments[0] &&
        ts.isStringLiteral(value.arguments[0])
      )
        variants.add(value.arguments[0].text);
    }
    ts.forEachChild(node, collectVariants);
  }
  if (!orchestration) throw new Error("Missing orchestration command union.");
  collectVariants(orchestration);
  const settings = declarations(root, "settings.ts");
  const clientFields = structFields(settings.get("ClientSettingsSchema"));
  const serverFields = structFields(settings.get("ServerSettings"));
  return {
    declarations: {
      "Named WebSocket methods": methods,
      "Static keyboard commands": commands,
      "Literal type tags in the orchestration command union": variants,
      "Top-level client settings": new Set(clientFields.keys()),
      "Top-level server settings": new Set(serverFields.keys()),
    },
    defaults: { client: scalarDefaults(clientFields), server: scalarDefaults(serverFields) },
    bindings: literalKeybindings(root),
  };
}

function inlineCode(value: string): string {
  const escaped = value.replaceAll("|", "\\|");
  const fence = "\x60".repeat(
    1 + Math.max(0, ...(escaped.match(/`+/g) ?? []).map((s) => s.length)),
  );
  const padding = fence.length > 1 ? " " : "";
  return fence + padding + escaped + padding + fence;
}

if (!process.argv[2])
  throw new Error("Usage: bun scripts/compare-t3-contracts.ts /path/to/t3code-main");
const upstream = inventory(resolve(process.argv[2]));
const tabs = inventory(resolve(import.meta.dirname, ".."));
for (const name of Object.keys(upstream.declarations) as Array<
  keyof typeof upstream.declarations
>) {
  const upstreamEntries = upstream.declarations[name];
  const tabsEntries = tabs.declarations[name];
  const missing = [...upstreamEntries].filter((entry) => !tabsEntries.has(entry)).toSorted();
  console.log(
    `### ${name}\n\n${upstreamEntries.size} T3 · ${tabsEntries.size} Tabs · ${upstreamEntries.size - missing.length} shared · ${missing.length} T3-only\n`,
  );
  if (name.includes("settings")) {
    console.log(missing.map(inlineCode).join(", "));
  } else {
    const groups = new Map<string, string[]>();
    for (const id of missing) {
      const prefix = id.split(".")[0] ?? id;
      const entries = groups.get(prefix) ?? [];
      entries.push(id);
      groups.set(prefix, entries);
    }
    for (const values of groups.values()) console.log("- " + values.map(inlineCode).join(", "));
  }
  console.log();
}

console.log("### Different literal defaults on shared settings\n");
console.log("| Scope | Setting | T3 | Tabs |\n| --- | --- | --- | --- |");
for (const scope of ["client", "server"] as const) {
  for (const name of [...upstream.defaults[scope].keys()].toSorted()) {
    const source = upstream.defaults[scope].get(name);
    const target = tabs.defaults[scope].get(name);
    if (source === undefined || target === undefined || source === target) continue;
    console.log(
      `| ${scope} | ${inlineCode(name)} | ${inlineCode(source)} | ${inlineCode(target)} |`,
    );
  }
}

console.log("\n### Different literal default shortcut rules\n");
console.log("| Command | T3 | Tabs |\n| --- | --- | --- |");
for (const name of [...upstream.bindings.keys()].toSorted()) {
  const source = upstream.bindings.get(name) ?? [];
  const target = tabs.bindings.get(name) ?? [];
  if (JSON.stringify(source) === JSON.stringify(target)) continue;
  const rules = (values: string[]) => (values.length ? values.map(inlineCode).join("<br>") : "—");
  console.log(`| ${inlineCode(name)} | ${rules(source)} | ${rules(target)} |`);
}
