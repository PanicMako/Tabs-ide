import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const languages = [
  ["", "Plain text"],
  ["asm", "Assembly"],
  ["bash", "Bash"],
  ["c", "C"],
  ["cpp", "C++"],
  ["csharp", "C#"],
  ["css", "CSS"],
  ["dart", "Dart"],
  ["diff", "Diff"],
  ["dockerfile", "Dockerfile"],
  ["elixir", "Elixir"],
  ["go", "Go"],
  ["graphql", "GraphQL"],
  ["haskell", "Haskell"],
  ["html", "HTML"],
  ["java", "Java"],
  ["javascript", "JavaScript"],
  ["json", "JSON"],
  ["jsx", "JSX"],
  ["kotlin", "Kotlin"],
  ["lua", "Lua"],
  ["markdown", "Markdown"],
  ["php", "PHP"],
  ["powershell", "PowerShell"],
  ["python", "Python"],
  ["r", "R"],
  ["ruby", "Ruby"],
  ["rust", "Rust"],
  ["scala", "Scala"],
  ["scss", "SCSS"],
  ["sql", "SQL"],
  ["svelte", "Svelte"],
  ["swift", "Swift"],
  ["systemverilog", "SystemVerilog"],
  ["toml", "TOML"],
  ["tsx", "TSX"],
  ["typescript", "TypeScript"],
  ["verilog", "Verilog"],
  ["vhdl", "VHDL"],
  ["vue", "Vue"],
  ["xml", "XML"],
  ["yaml", "YAML"],
  ["zig", "Zig"],
] as const;

const aliases = new Map<string, string>([
  ["assembly", "asm"],
  ["cs", "csharp"],
  ["c++", "cpp"],
  ["js", "javascript"],
  ["md", "markdown"],
  ["plaintext", ""],
  ["py", "python"],
  ["rb", "ruby"],
  ["rs", "rust"],
  ["s", "asm"],
  ["sh", "bash"],
  ["shell", "bash"],
  ["sv", "systemverilog"],
  ["system-verilog", "systemverilog"],
  ["text", ""],
  ["ts", "typescript"],
  ["txt", ""],
  ["yml", "yaml"],
]);

export function ComposerCodeLanguageSelect({
  info,
  onChange,
}: {
  info: string;
  onChange: (nextInfo: string) => void;
}) {
  const [leading = "", raw = "", rest = ""] = /^(\s*)(\S*)(.*)$/.exec(info)?.slice(1) ?? [];
  const current = aliases.get(raw.toLowerCase()) ?? raw.toLowerCase();
  const known = languages.find(([id]) => id === current);
  return (
    <Select
      value={current}
      onValueChange={(language) => {
        if (typeof language !== "string" || language === current) return;
        onChange(
          language ? `${leading}${language}${rest}` : rest.trim() ? `${leading}text${rest}` : "",
        );
      }}
    >
      <SelectTrigger size="xs" variant="ghost" aria-label={`Code language: ${known?.[1] ?? raw}`}>
        <SelectValue>{known?.[1] ?? raw}</SelectValue>
      </SelectTrigger>
      <SelectPopup side="top" className="max-h-64 min-w-40">
        {!known && <SelectItem value={current}>{raw}</SelectItem>}
        {languages.map(([id, label]) => (
          <SelectItem key={label} value={id}>
            {label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
