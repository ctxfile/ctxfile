import type { Element } from "./driver.js";

// What can't be taken back, or speaks for the user. The labels are in the language the app is in.
const words = [
  "send|sent|reply all|forward|post|publish|share|tweet|submit|upload|invite|comment",
  "delete|remove|erase|trash|discard|empty|clear|reset|format|uninstall|unsubscribe|leave|block|archive",
  "buy|pay|purchase|order|checkout|check out|book|reserve|subscribe|donate|transfer|withdraw|deposit|sell|trade|bid|renew|upgrade",
  "accept|agree|allow|approve|authori[sz]e|grant|confirm|sign|install|download|join|call|log ?out|sign ?out|shut ?down|restart",
  "senden|absenden|löschen|entfernen|kaufen|bezahlen|bestellen|buchen|überweisen|bestätigen|zustimmen|veröffentlichen|teilen|akzeptieren|erlauben",
  "envoyer|supprimer|effacer|acheter|payer|commander|réserver|virer|confirmer|accepter|publier|partager|autoriser",
  "enviar|eliminar|borrar|comprar|pagar|pedir|reservar|transferir|confirmar|aceptar|publicar|compartir|permitir",
  "excluir|apagar|aceitar|compartilhar|partilhar|autorizar|invia|elimina|cancella|acquista|paga|ordina|prenota|conferma|accetta|pubblica|condividi",
  "verzenden|versturen|verwijderen|kopen|betalen|bestellen|boeken|overmaken|bevestigen|accepteren|plaatsen|delen|toestaan",
].join("|");
const whole = (list: string) => new RegExp("(?<![\\p{L}\\p{N}])(?:" + list + ")(?![\\p{L}\\p{N}])", "iu");
const weighty = whole(words);
const secret = /passw|passcode|passphrase|kennwort|contraseña|mot de passe|senha|wachtwoord|\bpin\b|one.?time|verification code|security code|\bcv[cv]\b|card number|\biban\b|social security|\bssn\b/i;

const kind = ({ role }: Element) => role.replace(/^AX/, "").toLowerCase();
const pressable = new Set(["button", "link", "menuitem", "menubutton", "menubaritem", "popupbutton", "checkbox", "radiobutton", "switch", "toggle", "tab", "disclosuretriangle", "incrementor", "slider"]);
/** They take the focus, or show something. */
const quiet = new Set(["textfield", "textarea", "searchfield", "securetextfield", "combobox", "statictext", "heading"]);
const rows = new Set(["row", "cell", "gridcell", "listitem", "treeitem", "option"]);
/** Text in a row says what it is about, not what pressing it does. */
const shown = new Set(["statictext", "heading", "image"]);

const isNamed = (elements: Element[]) => elements.some(({ label }) => /[\p{L}\p{N}]/u.test(label));
function inside(element: Element, all: Element[]): Element[] {
  const found = new Set([element.index]);
  // Whatever holds something always comes before it.
  return all.filter((item) => item.parent !== undefined && found.has(item.parent) && !!found.add(item.index));
}
/** What really gets the press: a picture or text in a button presses the button. */
function target(element: Element, all: Element[]): Element {
  const seen = new Set<number>();
  for (let item: Element | undefined = element; item && !seen.has(item.index); ) {
    if (pressable.has(kind(item))) return item;
    seen.add(item.index);
    const parent: number | undefined = item.parent;
    item = all.find(({ index }) => index === parent);
  }
  return element;
}

/** The element that makes pressing this one need the user's yes, if there is one. One without a name might do anything. */
export function weight(element: Element, all: Element[]): Element | undefined {
  const pressed = target(element, all);
  const role = kind(pressed);
  const held = inside(pressed, all);
  // A press on something that holds others lands on one of them.
  const heavy = [pressed, ...(rows.has(role) ? held.filter((item) => !shown.has(kind(item))) : held)].find(({ label }) => weighty.test(label));
  if (heavy || quiet.has(role) || rows.has(role)) return heavy;
  if (pressable.has(role) || role === "image") return isNamed([pressed, ...held]) ? undefined : pressed;
  return held.find((item) => pressable.has(kind(item)) && !isNamed([item, ...inside(item, all)]));
}

/** Everything that says what pressing this does. After a yes it still has to be the same. */
export function meaning(element: Element, all: Element[]): string {
  const pressed = target(element, all);
  return [pressed, ...inside(pressed, all)].map(({ role, label }) => role + "\0" + label).join("\0\0");
}

const fields = new Set(["textfield", "textarea", "searchfield", "securetextfield", "combobox"]);
export const isField = (element: Element) => fields.has(kind(element));
export const isSecretField = ({ role, label }: Element) => /secure/i.test(role) || secret.test(label);

const lookup = whole("search|filter|find|suche|suchen|recherche|rechercher|buscar|cerca|zoeken|pesquisar");
/** Return only looks something up here. Anywhere else it may send. */
export const isLookup = (element: Element) => /search/i.test(element.role) || lookup.test(element.label);
