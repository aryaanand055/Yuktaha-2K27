// Spreadsheets run cells that start with these characters as formulas.
const cell = (v) => {
  const s = String(v ?? '');
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`;
};

export const csv = (res, name, lines) =>
  res.attachment(`${name}.csv`).type('text/csv').send('\ufeff' + lines.map((l) => l.map(cell).join(',')).join('\r\n'));
