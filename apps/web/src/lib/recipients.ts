import Papa from "papaparse";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ParsedRecipientsResult {
  valid: string[];
  invalidCount: number;
}

export interface StructuredLead {
  email: string;
  name?: string;
  company?: string;
  role?: string;
}

export interface ParsedStructuredLeadsResult {
  leads: StructuredLead[];
  invalidCount: number;
}

export function isValidEmail(value: string): boolean {
  return EMAIL_REGEX.test(value.trim());
}

export function parseManualRecipients(raw: string): ParsedRecipientsResult {
  const tokens = raw
    .split(/[\n,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  return deduplicateEmails(tokens);
}

export function deduplicateEmails(tokens: string[]): ParsedRecipientsResult {
  const seen = new Set<string>();
  const valid: string[] = [];
  let invalidCount = 0;

  for (const rawToken of tokens) {
    const token = rawToken.trim();
    if (!token) continue;

    if (!isValidEmail(token)) {
      invalidCount += 1;
      continue;
    }

    const lower = token.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      valid.push(token);
    }
  }

  return { valid, invalidCount };
}

export function parseRecipientsCsv(file: File): Promise<ParsedRecipientsResult> {
  return new Promise((resolve, reject) => {
    Papa.parse<Record<string, unknown>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        const fields = results.meta.fields ?? [];
        const emailColumn = fields.find((f) =>
          /^(e-?mail|email_?address|recipient|lead_?email)$/i.test(f.trim()),
        );

        const extracted: string[] = [];
        let invalidCount = 0;

        if (emailColumn) {
          for (const row of results.data) {
            const cell = String(row[emailColumn] ?? "").trim();
            if (!cell) continue;
            if (isValidEmail(cell)) {
              extracted.push(cell);
            } else {
              invalidCount += 1;
            }
          }
          const deduped = deduplicateEmails(extracted);
          resolve({
            valid: deduped.valid,
            invalidCount: invalidCount + deduped.invalidCount,
          });
          return;
        }

        // Fallback: scan across all columns for email-like values
        for (const row of results.data) {
          const values = Object.values(row)
            .map((v) => String(v ?? "").trim())
            .filter(Boolean);

          const emailInRow = values.find((v) => isValidEmail(v));
          if (emailInRow) {
            extracted.push(emailInRow);
          } else if (values.length > 0) {
            invalidCount += 1;
          }
        }

        const deduped = deduplicateEmails(extracted);
        resolve({
          valid: deduped.valid,
          invalidCount: invalidCount + deduped.invalidCount,
        });
      },
      error: (err) => reject(err),
    });
  });
}

export function parseStructuredLeadsCsv(
  file: File,
): Promise<ParsedStructuredLeadsResult> {
  return new Promise((resolve, reject) => {
    Papa.parse<Record<string, unknown>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        const fields = results.meta.fields ?? [];
        const findCol = (pattern: RegExp) =>
          fields.find((f) => pattern.test(f.trim()));

        const emailCol = findCol(/^(e-?mail|email_?address|recipient|lead_?email)$/i);
        const nameCol = findCol(/^(full_?name|name|contact_?name|first_?name)$/i);
        const companyCol = findCol(/^(company|company_?name|organization|org)$/i);
        const roleCol = findCol(/^(role|title|job_?title|position)$/i);

        const seen = new Set<string>();
        const leads: StructuredLead[] = [];
        let invalidCount = 0;

        for (const row of results.data) {
          const rawEmail = emailCol
            ? String(row[emailCol] ?? "").trim()
            : Object.values(row)
                .map((v) => String(v ?? "").trim())
                .find((v) => isValidEmail(v)) ?? "";

          if (!rawEmail || !isValidEmail(rawEmail)) {
            invalidCount += 1;
            continue;
          }

          const lower = rawEmail.toLowerCase();
          if (seen.has(lower)) {
            invalidCount += 1;
            continue;
          }
          seen.add(lower);

          const name = nameCol ? String(row[nameCol] ?? "").trim() : "";
          const company = companyCol ? String(row[companyCol] ?? "").trim() : "";
          const role = roleCol ? String(row[roleCol] ?? "").trim() : "";

          leads.push({
            email: rawEmail,
            ...(name ? { name } : {}),
            ...(company ? { company } : {}),
            ...(role ? { role } : {}),
          });
        }

        resolve({ leads, invalidCount });
      },
      error: (err) => reject(err),
    });
  });
}
