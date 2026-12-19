/** Tekst van spelers (namen) veilig in innerHTML zetten. */
export function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
