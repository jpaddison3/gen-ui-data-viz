import { promises as fs } from "node:fs";
import path from "node:path";

const MEMORY_ROOT = path.join(process.cwd(), "data", "memories");
const PUBLIC_MEMORY_ROOT = "/memories";
const MAX_FILE_CHARS = 80_000;

export type MemoryCommand =
  | {
      command: "view";
      path: string;
      view_range?: [number, number];
    }
  | {
      command: "create";
      path: string;
      file_text: string;
    }
  | {
      command: "str_replace";
      path: string;
      old_str: string;
      new_str: string;
    }
  | {
      command: "insert";
      path: string;
      insert_line: number;
      insert_text: string;
    }
  | {
      command: "delete";
      path: string;
    }
  | {
      command: "rename";
      old_path: string;
      new_path: string;
    };

export async function listMemoryFiles(): Promise<string[]> {
  await ensureMemoryRoot();
  const files: string[] = [];

  async function walk(dir: string, depth: number) {
    if (depth > 2) {
      return;
    }

    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) {
        continue;
      }

      const fullPath = path.join(dir, entry.name);
      const publicPath = toPublicPath(fullPath);
      files.push(publicPath);

      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1);
      }
    }
  }

  await walk(MEMORY_ROOT, 1);
  return files.sort();
}

export async function executeMemoryCommand(input: unknown): Promise<string> {
  await ensureMemoryRoot();
  const command = input as Partial<MemoryCommand>;

  try {
    switch (command.command) {
      case "view":
        return await viewMemoryPath(requiredString(command.path, "path"), command.view_range);
      case "create":
        return await createMemoryFile(
          requiredString(command.path, "path"),
          requiredString(command.file_text, "file_text")
        );
      case "str_replace":
        return await replaceInMemoryFile(
          requiredString(command.path, "path"),
          requiredString(command.old_str, "old_str"),
          requiredString(command.new_str, "new_str")
        );
      case "insert":
        return await insertIntoMemoryFile(
          requiredString(command.path, "path"),
          requiredNumber(command.insert_line, "insert_line"),
          requiredString(command.insert_text, "insert_text")
        );
      case "delete":
        return await deleteMemoryPath(requiredString(command.path, "path"));
      case "rename":
        return await renameMemoryPath(
          requiredString(command.old_path, "old_path"),
          requiredString(command.new_path, "new_path")
        );
      default:
        return `Error: Unsupported memory command ${JSON.stringify(command.command)}`;
    }
  } catch (error) {
    return error instanceof Error ? error.message : "Error: Unknown memory tool failure";
  }
}

async function ensureMemoryRoot() {
  await fs.mkdir(MEMORY_ROOT, { recursive: true });
}

async function viewMemoryPath(publicPath: string, viewRange?: unknown): Promise<string> {
  const fullPath = resolveMemoryPath(publicPath);
  const stat = await safeStat(fullPath);

  if (!stat) {
    return `The path ${publicPath} does not exist. Please provide a valid path.`;
  }

  if (stat.isDirectory()) {
    const lines = await directoryListing(fullPath, publicPath);
    return `Here're the files and directories up to 2 levels deep in ${publicPath}, excluding hidden items and node_modules:\n${lines.join("\n")}`;
  }

  const text = await fs.readFile(fullPath, "utf8");
  if (text.length > MAX_FILE_CHARS) {
    return `Error: File ${publicPath} exceeds maximum readable size of ${MAX_FILE_CHARS} characters.`;
  }

  return formatFileWithLineNumbers(publicPath, text, parseViewRange(viewRange));
}

async function directoryListing(fullPath: string, publicPath: string): Promise<string[]> {
  const rows: string[] = [];

  async function walk(dir: string, label: string, depth: number) {
    const stat = await fs.stat(dir);
    rows.push(`${formatSize(stat.size)}\t${label}`);

    if (depth >= 2) {
      return;
    }

    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") {
        continue;
      }

      await walk(path.join(dir, entry.name), `${label}/${entry.name}`, depth + 1);
    }
  }

  await walk(fullPath, publicPath, 0);
  return rows;
}

async function createMemoryFile(publicPath: string, text: string): Promise<string> {
  const fullPath = resolveMemoryPath(publicPath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, text, { encoding: "utf8", flag: "wx" });
  return `File created successfully at: ${publicPath}`;
}

async function replaceInMemoryFile(publicPath: string, oldText: string, newText: string): Promise<string> {
  const fullPath = resolveMemoryPath(publicPath);
  const stat = await safeStat(fullPath);
  if (!stat || stat.isDirectory()) {
    return `Error: The path ${publicPath} does not exist. Please provide a valid path.`;
  }

  const text = await fs.readFile(fullPath, "utf8");
  const occurrences = findOccurrences(text, oldText);

  if (occurrences.length === 0) {
    return `No replacement was performed, old_str \`${oldText}\` did not appear verbatim in ${publicPath}.`;
  }

  if (occurrences.length > 1) {
    const lines = occurrences.map((index) => lineNumberAt(text, index)).join(", ");
    return `No replacement was performed. Multiple occurrences of old_str \`${oldText}\` in lines: ${lines}. Please ensure it is unique`;
  }

  const updated = text.replace(oldText, newText);
  await fs.writeFile(fullPath, updated, "utf8");
  return `The memory file has been edited.\n${formatFileWithLineNumbers(publicPath, updated, [
    Math.max(1, lineNumberAt(updated, occurrences[0]) - 2),
    lineNumberAt(updated, occurrences[0]) + 3
  ])}`;
}

async function insertIntoMemoryFile(publicPath: string, line: number, insertText: string): Promise<string> {
  const fullPath = resolveMemoryPath(publicPath);
  const stat = await safeStat(fullPath);
  if (!stat || stat.isDirectory()) {
    return `Error: The path ${publicPath} does not exist`;
  }

  const text = await fs.readFile(fullPath, "utf8");
  const lines = text.split("\n");
  const maxLine = lines.length;
  if (!Number.isInteger(line) || line < 0 || line > maxLine) {
    return `Error: Invalid \`insert_line\` parameter: ${line}. It should be within the range of lines of the file: [0, ${maxLine}]`;
  }

  lines.splice(line, 0, insertText.replace(/\n$/, ""));
  await fs.writeFile(fullPath, lines.join("\n"), "utf8");
  return `The file ${publicPath} has been edited.`;
}

async function deleteMemoryPath(publicPath: string): Promise<string> {
  const fullPath = resolveMemoryPath(publicPath);
  const stat = await safeStat(fullPath);
  if (!stat) {
    return `Error: The path ${publicPath} does not exist`;
  }

  await fs.rm(fullPath, { recursive: stat.isDirectory(), force: false });
  return `Successfully deleted ${publicPath}`;
}

async function renameMemoryPath(oldPublicPath: string, newPublicPath: string): Promise<string> {
  const oldFullPath = resolveMemoryPath(oldPublicPath);
  const newFullPath = resolveMemoryPath(newPublicPath);

  if (!(await safeStat(oldFullPath))) {
    return `Error: The path ${oldPublicPath} does not exist`;
  }

  if (await safeStat(newFullPath)) {
    return `Error: The destination ${newPublicPath} already exists`;
  }

  await fs.mkdir(path.dirname(newFullPath), { recursive: true });
  await fs.rename(oldFullPath, newFullPath);
  return `Successfully renamed ${oldPublicPath} to ${newPublicPath}`;
}

function resolveMemoryPath(publicPath: string): string {
  if (!publicPath.startsWith(PUBLIC_MEMORY_ROOT)) {
    throw new Error(`Error: Memory paths must start with ${PUBLIC_MEMORY_ROOT}`);
  }

  if (/%2e/i.test(publicPath) || publicPath.includes("..")) {
    throw new Error("Error: Memory path traversal is not allowed");
  }

  const relativePath = publicPath.slice(PUBLIC_MEMORY_ROOT.length).replace(/^\/+/, "");
  const resolved = path.resolve(MEMORY_ROOT, relativePath);
  const relative = path.relative(MEMORY_ROOT, resolved);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Error: Memory path traversal is not allowed");
  }

  return resolved;
}

function toPublicPath(fullPath: string): string {
  const relative = path.relative(MEMORY_ROOT, fullPath).split(path.sep).join("/");
  return relative ? `${PUBLIC_MEMORY_ROOT}/${relative}` : PUBLIC_MEMORY_ROOT;
}

async function safeStat(fullPath: string) {
  try {
    return await fs.stat(fullPath);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return null;
    }

    throw error;
  }
}

function formatFileWithLineNumbers(publicPath: string, text: string, range?: [number, number]): string {
  const lines = text.split("\n");
  const start = range ? Math.max(1, range[0]) : 1;
  const end = range ? Math.min(lines.length, range[1]) : lines.length;
  const selected = lines.slice(start - 1, end);
  const numbered = selected
    .map((line, index) => `${String(start + index).padStart(6, " ")}\t${line}`)
    .join("\n");

  return `Here's the content of ${publicPath} with line numbers:\n${numbered}`;
}

function parseViewRange(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 2) {
    return undefined;
  }

  const [start, end] = value;
  if (typeof start !== "number" || typeof end !== "number") {
    return undefined;
  }

  return [start, end];
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string") {
    throw new Error(`Error: Missing required string parameter ${name}`);
  }

  return value;
}

function requiredNumber(value: unknown, name: string): number {
  if (typeof value !== "number") {
    throw new Error(`Error: Missing required number parameter ${name}`);
  }

  return value;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes}B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)}K`;
  }

  return `${(bytes / 1024 / 1024).toFixed(1)}M`;
}

function findOccurrences(text: string, needle: string): number[] {
  if (!needle) {
    return [];
  }

  const indexes: number[] = [];
  let index = text.indexOf(needle);
  while (index !== -1) {
    indexes.push(index);
    index = text.indexOf(needle, index + needle.length);
  }

  return indexes;
}

function lineNumberAt(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}
