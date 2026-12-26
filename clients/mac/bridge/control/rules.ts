import type { Element } from "./driver.js";

// What can't be taken back, or speaks for the user. The labels are in the language the app is in.
const english = [
  "send|sent|reply all|forward|post|publish|share|tweet|submit|upload|invite|comment",
  "delete|remove|erase|trash|discard|empty|clear|reset|format|uninstall|unsubscribe|leave|block|archive",
  "buy|pay|purchase|order|checkout|check out|book|reserve|subscribe|donate|transfer|withdraw|deposit|sell|trade|bid|renew|upgrade",
  "accept|agree|allow|approve|authori[sz]e|grant|confirm|sign|install|download|join|call|log ?out|sign ?out|shut ?down|restart",
].join("|");
const words = [
  "senden|absenden|löschen|entfernen|kaufen|bezahlen|bestellen|buchen|überweisen|bestätigen|zustimmen|veröffentlichen|teilen|akzeptieren|erlauben",
  "envoyer|supprimer|effacer|acheter|payer|commander|réserver|virer|confirmer|accepter|publier|partager|autoriser",
  "enviar|eliminar|borrar|comprar|pagar|pedir|reservar|transferir|confirmar|aceptar|publicar|compartir|permitir",
  "excluir|apagar|aceitar|compartilhar|partilhar|autorizar|invia|elimina|cancella|acquista|paga|ordina|prenota|conferma|accetta|pubblica|condividi",
  "verzenden|versturen|verwijderen|kopen|betalen|bestellen|boeken|overmaken|bevestigen|accepteren|plaatsen|delen|toestaan",
  "skicka|radera|ta bort|köp|betala|godkänn|slett|slet|kjøp|køb|betal|godkend|lähetä|poista|osta|maksa|hyväksy",
  "gönder|sil|satın al|öde|onayla|kabul et|paylaş|usuń|kup|opublikuj|odeslat|smazat|koupit|kirim|hapus|beli|bayar|tuma|futa|nunua|lipa",
  "weiterleiten|renvoyer|transférer|reenviar|encaminhar|inoltra|doorsturen|papierkorb|corbeille|papelera|lixeira|cestino|prullenbak|prullenmand",
  "wyślij|zapłać|zamów|potwierdź|udostępnij|zaplatit|potvrdit|törlés|küldés|fizetés|șterge|ștergeți|trimite|trimiteți|cumpără|plătește",
  "xóa|xoá|gửi|mua|thanh toán|đặt hàng|xác nhận|đồng ý|đăng xuất|chia sẻ",
  "удалить|отправить|переслать|купить|оплатить|заказать|подтвердить|принять|разрешить|опубликовать|поделиться|очистить|выйти|отписаться|видалити|надіслати|купити|оплатити|підтвердити",
  "διαγραφή|αποστολή|αγορά|πληρωμή|επιβεβαίωση|αποδοχή|κοινοποίηση",
  "حذف|إرسال|ارسال|شراء|دفع|تأكيد|موافق|موافقة|قبول|نشر|مشاركة|خرید|پرداخت|تأیید|تایید",
  "מחק|מחיקה|שלח|שליחה|קנה|תשלום|אישור|פרסם|שתף",
  "हटाएं|हटाएँ|मिटाएं|भेजें|खरीदें|भुगतान करें|पुष्टि करें|स्वीकार करें|साझा करें",
].join("|");
/** The same in languages that write words without a space between them. */
const joined = new RegExp(
  [
    "削除|消去|送信|転送|投稿|公開|共有|購入|支払|注文|予約|承認|承諾|同意|許可|確定|退会|解約|ログアウト|ゴミ箱|迷惑メール",
    "删除|刪除|移除|清空|清除|发送|發送|传送|傳送|转发|轉發|发布|發布|發佈|发表|發表|分享|购买|購買|支付|付款|结账|結帳|下单|下單|订购|訂購|预订|預訂",
    "提交|接受|允许|允許|授权|授權|确认|確認|退出|登出|注销|註銷|退订|退訂|垃圾",
    "삭제|제거|보내기|전송|전달|게시|공유|구매|결제|주문|예약|동의|수락|허용|승인|확인|로그아웃|탈퇴|휴지통|스팸",
    "ลบ|ส่ง|แชร์|ซื้อ|ชำระ|ยืนยัน|ยอมรับ|อนุญาต|ออกจากระบบ",
  ]
    .join("|")
    .normalize("NFKC"),
  "u",
);
/** What several words say together. */
const phrases = "pre(?:order|book|pay)|(?:move|put)(?: [\\p{L}\\p{N}]+){0,3} (?:to|in|into)(?: the)? (?:bin|junk|spam)|mark(?: [\\p{L}\\p{N}]+){0,3} as (?:spam|junk)|report (?:spam|junk|abuse|phishing)";
/** They agree to whatever is asked around them. */
const vague = [
  "ok|okay|yes|continue|proceed|apply|save|don['’]t save|done|finish|replace|overwrite|merge|run|enable|disable|activate|deactivate|turn (?:on|off)|revoke",
  "ja|weiter|fortfahren|anwenden|sichern|speichern|nicht sichern|nicht speichern|fertig|ersetzen|aktivieren|deaktivieren",
  "oui|continuer|appliquer|enregistrer|ne pas enregistrer|terminer|remplacer|activer|désactiver",
  "sí|si|continuar|aplicar|guardar|no guardar|listo|finalizar|reemplazar|activar|desactivar|sim|salvar|não salvar|concluir|substituir|ativar|desativar",
  "sì|continua|applica|salva|non salvare|fine|sostituisci|attiva|disattiva|doorgaan|toepassen|opslaan|bewaar|niet bewaren|gereed|vervangen|inschakelen|uitschakelen",
  "evet|tamam|devam|kaydet|tak|zapisz|dalej|spara|fortsätt|lagre|gem|fortsett|fortsæt",
].join("|");
const whole = (list: string) => new RegExp("(?<![\\p{L}\\p{N}])(?:" + list.normalize("NFKC") + ")(?![\\p{L}\\p{N}])", "iu");
const unseen = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
/** A label as people read it: without invisible characters, and every letter written in one way. */
const read = (label: string) => label.replace(unseen, "").normalize("NFKC").replace(unseen, "").replace(/[\s\p{Cc}]+/gu, " ").trim();
const acts = whole("(?:re|un)?(?:" + english + ")|" + phrases + "|" + words);
const weighty = { test: (label: string) => acts.test(label) || joined.test(label) };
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
/** Everything around something, from the inside out. */
function around(element: Element, all: Element[]): Element[] {
  const found: Element[] = [];
  for (let index = element.parent; index !== undefined && !found.some((item) => item.index === index); ) {
    const item = all.find((other) => other.index === index);
    if (!item) break;
    found.push(item);
    index = item.parent;
  }
  return found;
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
  const marked = around(element, all).find((item) => dialogs.has(kind(item)));
  if (marked) return marked;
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
/** A field that names one of these passes on what is typed there, even if it searches too. */
const speaks = whole("message|reply|answer|ask|nachricht|antworten|répondre|mensaje|responder|mensagem|messaggio|rispondi|bericht|antwoorden|meddelande|wiadomość|mesaj");
const sends = whole("send|post|publish|senden|posten|envoyer|publier|enviar|publicar|invia|pubblica|verzenden|versturen|plaatsen|skicka|gönder|wyślij|отправить|إرسال|שלח");
const sendsJoined = /送信|投稿|发送|發送|传送|傳送|发布|發布|發佈|보내기|전송|ส่ง/u;
/** Everything in a window or a page is next to everything else in it. */
const wide = new Set(["window", "webarea", "application", "scrollarea"]);
/** Whether a button in the same small group sends what is in the field. */
function sendsBeside(element: Element, all: Element[]): boolean {
  const [group] = around(element, all);
  if (!group || wide.has(kind(group))) return false;
  return inside(group, all).some((item) => pressable.has(kind(item)) && [sends, sendsJoined].some((words) => words.test(read(item.label))));
}
/** Return only looks something up here. Anywhere else it may send. */
export function isLookup(element: Element, all: Element[] = []): boolean {
  const label = read(element.label);
  if (!/search/i.test(element.role) && !lookup.test(label)) return false;
  return !weighty.test(label) && !speaks.test(label) && !sendsBeside(element, all);
}

const bars = [
  /\baddress and search\b|\bsmart search field\b|\baddress bar\b|\b(?:enter|type)(?: an?| the)? (?:web ?site name|(?:web )?address|url)\b/i,
  /adress- und such|adressleiste|barre d['’]adresse|adresse et recherche|barra de (?:direcciones|endereços?)|barra degli indirizzi|adresbalk/i,
];
/** Whether a browser goes to what is typed here. A page can name its own fields like that, so one inside a page never counts. */
export function isAddressBar(element: Element, all: Element[]): boolean {
  return isField(element) && bars.some((name) => name.test(read(element.label))) && !around(element, all).some((item) => kind(item) === "webarea");
}

const menus = new Set(["popupbutton", "menubutton"]);
export const isMenu = (element: Element) => menus.has(kind(element));
const choices = new Set([...menus, "checkbox", "radiobutton", "switch", "toggle", "slider"]);
/** Something set on a form, such as who may see it or which account it is sent from. */
export const isChoice = (element: Element) => choices.has(kind(element));
/** What a field holds. Some keep names as buttons inside, and say nothing or only that something is there. */
export function heldBy(element: Element, all: Element[]): string | undefined {
  const { value } = element;
  if (kind(element) === "combobox" || (value !== undefined && !/^[\s\uFFFC]*\uFFFC[\s\uFFFC]*$/.test(value))) return value;
  return inside(element, all).flatMap((item) => item.label.trim() || (item.value ?? "").trim() || []).join(", ") || value;
}
