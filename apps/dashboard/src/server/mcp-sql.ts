const MAX_SQL_LENGTH = 32_768;

const ALLOWED_STARTS = new Set(["SELECT", "WITH", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "EXISTS"]);

const FORBIDDEN_KEYWORDS = [
  "INSERT",
  "ALTER",
  "DROP",
  "CREATE",
  "TRUNCATE",
  "ATTACH",
  "DETACH",
  "RENAME",
  "KILL",
  "SYSTEM",
  "GRANT",
  "REVOKE",
  "OPTIMIZE",
  "EXCHANGE",
  "BACKUP",
  "RESTORE",
  "REPLACE",
  "DELETE",
  "UPDATE",
  "OUTFILE",
  "INFILE",
  "SETTINGS",
  "FORMAT",
];

const FORBIDDEN_FUNCTIONS = [
  "url",
  "urlcluster",
  "file",
  "filecluster",
  "input",
  "dictionary",
  "oss",
  "cosn",
  "timeseriesdata",
  "timeseriestags",
  "timeseriesmetrics",
  "timeseriesselector",
];

const FORBIDDEN_FUNCTION_FAMILIES = [
  "remote",
  "s3",
  "gcs",
  "azure",
  "hdfs",
  "hive",
  "mysql",
  "postgresql",
  "mongodb",
  "redis",
  "jdbc",
  "odbc",
  "sqlite",
  "executable",
  "cluster",
  "iceberg",
  "deltalake",
  "hudi",
  "paimon",
  "ytsaurus",
  "arrowflight",
  "prometheus",
];

export type ValidatedSql =
  | { ok: true; sql: string; leadingKeyword: string; hints: string[] }
  | { ok: false; error: string };

function stripCommentsAndStrings(input: string): { unquoted: string; clean: string; hasSemicolonInside: boolean; error?: string } {
  let clean = "";
  let unquoted = "";
  let i = 0;
  const n = input.length;
  let quote: "'" | '"' | "`" | null = null;

  while (i < n) {
    const ch = input[i]!;
    const next = input[i + 1];

    if (quote) {
      const identifier = quote !== "'";
      clean += ch;
      if (ch === "\\" && next !== undefined) {
        clean += next;
        if (identifier) unquoted += next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        if (next === quote) {
          clean += next;
          if (identifier) unquoted += next;
          i += 2;
          continue;
        }
        quote = null;
        if (identifier) unquoted += " ";
        i++;
        continue;
      }
      if (identifier) unquoted += ch;
      i++;
      continue;
    }

    if (ch === "#" || ch === "$") {
      return { unquoted: "", clean: "", hasSemicolonInside: false, error: "Use -- or /* */ comments and '...' strings; # comments and $ heredocs are not accepted" };
    }

    if (ch === "-" && next === "-") {
      while (i < n && input[i] !== "\n" && input[i] !== "\r") i++;
      clean += " ";
      unquoted += " ";
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(input[i] === "*" && input[i + 1] === "/")) {
        if (input[i] === "/" && input[i + 1] === "*") {
          return { unquoted: "", clean: "", hasSemicolonInside: false, error: "Nested /* */ comments are not accepted" };
        }
        i++;
      }
      if (i >= n) return { unquoted: "", clean: "", hasSemicolonInside: false, error: "Unterminated /* comment" };
      i += 2;
      clean += " ";
      unquoted += " ";
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      clean += ch;
      unquoted += " ";
      i++;
      continue;
    }

    clean += ch;
    unquoted += ch;
    i++;
  }

  if (quote) return { unquoted: "", clean: "", hasSemicolonInside: false, error: "Unterminated quoted string or identifier" };
  const trimmedUnquoted = unquoted.trim().replace(/;+\s*$/, "");
  const hasSemicolonInside = trimmedUnquoted.includes(";");
  return { unquoted: trimmedUnquoted, clean: clean.trim().replace(/;+\s*$/, ""), hasSemicolonInside };
}

export function validateReadOnlySql(rawSql: string): ValidatedSql {
  if (typeof rawSql !== "string") return { ok: false, error: "SQL must be a string" };
  const trimmed = rawSql.trim();
  if (!trimmed) return { ok: false, error: "SQL query is empty" };
  if (trimmed.length > MAX_SQL_LENGTH) return { ok: false, error: `SQL exceeds ${MAX_SQL_LENGTH} characters` };

  const { unquoted, clean, hasSemicolonInside, error } = stripCommentsAndStrings(trimmed);
  if (error) return { ok: false, error };
  if (!clean) return { ok: false, error: "SQL query is empty after stripping comments" };
  if (hasSemicolonInside) return { ok: false, error: "Multiple statements are not allowed" };

  const firstMatch = /^\s*\(?([A-Za-z]+)/.exec(unquoted);
  const leading = firstMatch?.[1]?.toUpperCase() ?? "";
  if (!ALLOWED_STARTS.has(leading)) {
    return { ok: false, error: `Only read-only queries (${[...ALLOWED_STARTS].join(", ")}) are allowed` };
  }

  for (const kw of FORBIDDEN_KEYWORDS) {
    const pattern = new RegExp(`\\b${kw}\\b(?!\\s*[.(])`, "i");
    if (pattern.test(unquoted)) {
      if (kw === "FORMAT") return { ok: false, error: "Omit FORMAT clauses; results are returned as structured JSON" };
      if (kw === "SETTINGS") return { ok: false, error: "Inline SETTINGS overrides are not allowed; use tool parameters" };
      return { ok: false, error: `Forbidden SQL keyword: ${kw}` };
    }
  }

  for (const call of unquoted.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    const fn = call[1]!.toLowerCase();
    if (FORBIDDEN_FUNCTIONS.includes(fn) || FORBIDDEN_FUNCTION_FAMILIES.some((family) => fn.startsWith(family))) {
      return { ok: false, error: `Table function ${call[1]}() is not allowed` };
    }
  }

  const hints: string[] = [];
  if (/\btelemetry\.events\b/i.test(unquoted)) {
    hints.push("Tip: querying telemetry.otel_logs directly with toDate(Timestamp) bounds avoids FINAL + map casts and is 4x–100x faster.");
  }
  if (/\btelemetry\.otel_logs\b/i.test(unquoted) && !/\btoDate\s*\(\s*Timestamp\s*\)/i.test(unquoted) && leading === "SELECT") {
    hints.push("Tip: add `toDate(Timestamp) >= today() - 7 AND toDate(Timestamp) <= today()` to enable ClickHouse partition & primary-key pruning.");
  }

  return { ok: true, sql: clean, leadingKeyword: leading, hints };
}
