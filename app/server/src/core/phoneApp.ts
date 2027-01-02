import { lang, tr } from '../i18n.ts';

/*
 * LazyWhale on a phone's home screen: the name under its icon is the one in the set language (LazyWhale, 懒鲸). An
 * iPhone reads it from the page, Android from the manifest. It stays as it was when added; adding it again renames it.
 */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** phone.html with that name, and the manifest's address per language, so a browser does not keep the other one's. */
export const namedPhonePage = (html: string) => html
  .replace(/(<meta name="apple-mobile-web-app-title" content=")[^"]*/, (_all, head: string) => head + esc(tr('common.lazywhale')))
  .replace(/phone\.webmanifest(\?[^"]*)?"/, () => `phone.webmanifest?l=${lang()}"`);

/** app/web/public/phone.webmanifest with that name. */
export const namedManifest = (text: string) => ({ ...JSON.parse(text) as object, name: tr('common.lazywhale'), short_name: tr('common.lazywhale') });
