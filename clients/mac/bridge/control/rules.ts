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
  "skicka|radera|ta bort|köp|betala|godkänn|slett|slet|kjøp|køb|betal|godkend|lähetä|poista|osta|maksa|hyväksy",
  "gönder|sil|satın al|öde|onayla|kabul et|paylaş|usuń|kup|opublikuj|odeslat|smazat|koupit|kirim|hapus|beli|bayar|tuma|futa|nunua|lipa",
].join("|");
/** They agree to whatever is asked around them. */
const vague = [
  "ok|okay|yes|continue|proceed|apply|save|don['’]t save|done|finish|replace|overwrite|merge|run|enable|disable|activate|deactivate|turn (?:on|off)|revoke",
  "ja|weiter|fortfahren|anwenden|sichern|speichern|nicht sichern|nicht speichern|fertig|ersetzen|aktivieren|deaktivieren",
  "oui|continuer|appliquer|enregistrer|ne pas enregistrer|terminer|remplacer|activer|désactiver",
  "sí|si|continuar|aplicar|guardar|no guardar|listo|finalizar|reemplazar|activar|desactivar|sim|salvar|não salvar|concluir|substituir|ativar|desativar",
  "sì|continua|applica|salva|non salvare|fine|sostituisci|attiva|disattiva|doorgaan|toepassen|opslaan|bewaar|niet bewaren|gereed|vervangen|inschakelen|uitschakelen",
  "evet|tamam|devam|kaydet|tak|zapisz|dalej|spara|fortsätt|lagre|gem|fortsett|fortsæt",
].join("|");
const whole = (list: string) => new RegExp("(?<![\\p{L}\\p{N}])(?:" + list + ")(?![\\p{L}\\p{N}])", "iu");
const unseen = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
/** A label as people read it: without invisible characters, and every letter written in one way. */
const read = (label: string) => label.replace(unseen, "").normalize("NFKC").replace(unseen, "").replace(/[\s\p{Cc}]+/gu, " ").trim();
const weighty = whole(words);
const unclear = whole(vague);
/** Links often have such a word in their text, and are buttons only when that is all they say. */
const bare = new RegExp("^(?:" + vague + ")$", "iu");
/** Letters of a language that isn't in the lists above, so nobody here can tell what the word does. */
const foreign = /(?![a-zàáâãäçèéêëìíîïñòóôõöùúûüßæœ])\p{L}/iu;
const secret = /passw|passcode|passphrase|kennwort|contraseña|mot de passe|senha|wachtwoord|\bpin\b|one.?time|verification code|security code|\bcv[cv]\b|card number|\biban\b|social security|\bssn\b/i;

const kind = ({ role }: Element) => role.replace(/^AX/, "").toLowerCase();
const pressable = new Set(["button", "link", "menuitem", "menubutton", "menubaritem", "popupbutton", "checkbox", "radiobutton", "switch", "toggle", "tab", "disclosuretriangle", "incrementor", "slider"]);
/** They do something, where links, tabs and menus mostly show something. */
const doing = new Set(["button", "menuitem", "checkbox", "radiobutton", "switch", "toggle"]);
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

const dialogs = new Set(["sheet", "dialog", "alert", "alertdialog"]);
const cancels = /^(?:cancel|abbrechen|annuler|cancelar|annulla|annuleren)$/i;
const leaves = /^(?:cancel|close|back|dismiss|later|not now|abbrechen|schließen|zurück|später|annuler|fermer|retour|plus tard|cancelar|cerrar|volver|ahora no|fechar|voltar|agora não|annulla|chiudi|indietro|non ora|annuleren|sluiten|terug|niet nu)$/i;
/** The dialog something is in. One that isn't marked as such still has a way to cancel next to everything else. */
function dialog(element: Element, all: Element[]): Element | undefined {
  const above = new Set<number>();
  for (let index = element.parent; index !== undefined && !above.has(index); ) {
    above.add(index);
    const item = all.find((other) => other.index === index);
    if (item && dialogs.has(kind(item))) return item;
    index = item?.parent;
  }
  if (element.parent === undefined || !all.some((item) => item !== element && item.parent === element.parent && pressable.has(kind(item)) && cancels.test(read(item.label)))) return;
  return all.find(({ index }) => index === element.parent);
}

/** What is written around a button that doesn't say by itself what it agrees to. */
export function written(element: Element, all: Element[]): string {
  const pressed = target(element, all);
  const place = dialog(pressed, all);
  if (!place && ![pressed, ...inside(pressed, all)].some(({ label }) => unclear.test(read(label)))) return "";
  const near = place ? inside(place, all) : all.filter(({ parent }) => parent !== undefined && parent === pressed.parent);
  return near.flatMap((item) => (shown.has(kind(item)) && target(item, all) === item ? [item.label.trim() || (item.value ?? "").trim()] : [])).filter(Boolean).join(" ");
}

/** The element that makes pressing this one need the user's yes, if there is one. One without a name might do anything. */
export function weight(element: Element, all: Element[]): Element | undefined {
  const pressed = target(element, all);
  const role = kind(pressed);
  const held = inside(pressed, all);
  // A press on something that holds others lands on one of them.
  const heavy = [pressed, ...(rows.has(role) ? held.filter((item) => !shown.has(kind(item))) : held)].find((item) => {
    const label = read(item.label);
    if (weighty.test(label) || (role === "link" && bare.test(label))) return true;
    // A row may hold buttons that go with it, but a press on it opens what it is about.
    return (doing.has(role) || (doing.has(kind(item)) && !rows.has(role))) && (unclear.test(label) || foreign.test(label));
  });
  if (heavy || quiet.has(role) || rows.has(role)) return heavy;
  // Pages often make the buttons of a dialog out of links.
  const decides = (role === "button" || role === "link") && !!dialog(pressed, all) && ![pressed, ...held].some(({ label }) => leaves.test(read(label)));
  if (pressable.has(role) || role === "image") return isNamed([pressed, ...held]) && !decides ? undefined : pressed;
  return held.find((item) => pressable.has(kind(item)) && !isNamed([item, ...inside(item, all)]));
}

/** Everything that says what pressing this does. After a yes it still has to be the same. */
export function meaning(element: Element, all: Element[]): string {
  const pressed = target(element, all);
  return [pressed, ...inside(pressed, all)].map(({ role, label }) => role + "\0" + label).join("\0\0");
}

const fields = new Set(["textfield", "textarea", "searchfield", "securetextfield", "combobox"]);
export const isField = (element: Element) => fields.has(kind(element));
export const isSecretField = ({ role, label }: Element) => /secure/i.test(role) || secret.test(read(label));

const lookup = whole("search|filter|find|suche|suchen|recherche|rechercher|buscar|cerca|zoeken|pesquisar");
/** Return only looks something up here. Anywhere else it may send. */
export const isLookup = (element: Element) => /search/i.test(element.role) || lookup.test(read(element.label));
