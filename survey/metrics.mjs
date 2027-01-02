// Verdicts are reported separately. A no-reference fixture does not establish
// that its script is safe to remove; in particular startup behavior is unknown.
const verdicts = ['unused', 'likely', 'review', 'used', 'service', 'error'];

export function distribution(rows, field) {
  const result = Object.fromEntries(verdicts.map(v => [v, 0]));
  for (const row of rows) {
    const verdict = row[field]?.[0];
    result[verdicts.includes(verdict) && verdict !== 'error' ? verdict : 'error']++;
  }
  return result;
}

export function formatDistribution(counts) {
  return verdicts.map(v => `${v}=${counts[v]}`).join(', ');
}
