// Pure rename-rule logic. No filesystem access here: the functions turn a set
// of paths into new names and flag in-batch conflicts, so the UI can preview
// safely before any real rename is invoked.

export interface RenameOptions {
  find: string;
  replace: string;
  useRegex: boolean;
  matchCase: boolean;
  caseMode: "none" | "upper" | "lower";
  useNumber: boolean;
  numberStart: number;
  numberDigits: number;
  numberSeparator: string;
  includeExtension: boolean;
}

export interface ParsedPath {
  dir: string;
  base: string;
  ext: string;
}

export interface RenamePreview {
  original: string;
  renamed: string;
  changed: boolean;
  conflict: boolean;
}

export function splitPath(path: string): ParsedPath {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const dir = path.slice(0, slash + 1);
  const full = path.slice(slash + 1);
  const dot = full.lastIndexOf(".");
  // A leading dot (".bashrc") is a hidden file, not an extension.
  if (dot <= 0) return { dir, base: full, ext: "" };
  return { dir, base: full.slice(0, dot), ext: full.slice(dot) };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Apply the find/replace step, honouring regex and case-sensitivity flags. */
function applyFindReplace(text: string, options: RenameOptions): string {
  if (!options.find) return text;
  if (options.useRegex) {
    const flags = `g${options.matchCase ? "" : "i"}`;
    return text.replace(new RegExp(options.find, flags), options.replace);
  }
  if (options.matchCase) return text.split(options.find).join(options.replace);
  return text.replace(new RegExp(escapeRegExp(options.find), "gi"), options.replace);
}

/** Compute the full new path for one file at its zero-based batch index. */
export function buildNewName(path: string, index: number, options: RenameOptions): string {
  const { dir, base, ext } = splitPath(path);
  let working = options.includeExtension ? base + ext : base;

  working = applyFindReplace(working, options);

  if (options.caseMode === "upper") working = working.toUpperCase();
  else if (options.caseMode === "lower") working = working.toLowerCase();

  if (options.useNumber) {
    const number = String(options.numberStart + index).padStart(
      Math.max(1, options.numberDigits),
      "0",
    );
    working = `${working}${options.numberSeparator}${number}`;
  }

  return dir + working + (options.includeExtension ? "" : ext);
}

/** Build previews for every path and flag duplicate targets within the batch. */
export function buildPreviews(paths: string[], options: RenameOptions): RenamePreview[] {
  const targets = paths.map((path, index) => buildNewName(path, index, options));
  const counts = new Map<string, number>();
  for (const target of targets) counts.set(target, (counts.get(target) ?? 0) + 1);

  return paths.map((original, index) => {
    const renamed = targets[index];
    return {
      original,
      renamed,
      changed: renamed !== original,
      conflict: (counts.get(renamed) ?? 0) > 1,
    };
  });
}
