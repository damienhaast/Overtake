/** Tekst van spelers (namen) veilig in innerHTML zetten. */
export function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Icoon uit Flaticon UIcons, regular rounded (stylesheet in index.html); `name` zonder `fi-rr-`. */
export const icon = (name: string) => `<i class="fi fi-rr-${name}" aria-hidden="true"></i>`;
