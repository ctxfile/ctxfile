import * as SecureStore from "expo-secure-store";
import { pairingLink, parsePairing, themes, type Pairing, type Theme } from "../../../shared/voice";

const name = "pairing";
const look = "theme";

/** The pairing code is the only credential, so it lives in the Keychain or Keystore and never leaves the phone in a backup. */
export async function loadPairing(): Promise<Pairing | undefined> {
  try {
    const link = await SecureStore.getItemAsync(name);
    return link ? parsePairing(link) : undefined;
  } catch (error) {
    // A restored phone can't read what the old one stored. Pairing again fixes it.
    console.error("The saved computer could not be read", error);
    return undefined;
  }
}

export async function savePairing(pairing: Pairing): Promise<void> {
  const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
  await SecureStore.setItemAsync(name, pairingLink(pairing), options);
}

export async function forgetPairing(): Promise<void> {
  await SecureStore.deleteItemAsync(name);
}

export async function loadTheme(): Promise<Theme> {
  try {
    const saved = await SecureStore.getItemAsync(look);
    return themes.find((theme) => theme === saved) ?? "system";
  } catch (error) {
    console.error("The saved look could not be read", error);
    return "system";
  }
}

export async function saveTheme(theme: Theme): Promise<void> {
  await SecureStore.setItemAsync(look, theme);
}
