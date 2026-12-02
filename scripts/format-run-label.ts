export function isRunLabel(label: string): boolean {
  return /^[a-z]+\-\d+$/.test(label);
}
