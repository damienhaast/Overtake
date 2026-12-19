/** Het laadscherm uit index.html: tekst bijwerken, verbergen of een fout tonen. */
const el = () => document.getElementById('loading');

export const loading = {
  set(text: string) {
    const t = el()?.querySelector('.text');
    if (t) t.textContent = text;
  },
  /** Weer tonen (na het homescherm: circuit en auto laden). */
  show(text: string) {
    el()?.classList.remove('done', 'error');
    this.set(text);
  },
  /** Fade uit (blijft in de DOM voor een volgende keer, maar vangt geen klikken). */
  hide() {
    el()?.classList.add('done');
  },
  fail(message: string) {
    el()?.classList.add('error');
    this.set(message);
  },
};
