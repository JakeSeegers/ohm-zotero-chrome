// Export / import of the extension's settings (keys included) as a password-encrypted JSON file.
// Encryption: AES-GCM (256-bit) with a key made from your password by PBKDF2-SHA-256.
// The file is only as safe as the password: use one you don't use anywhere else.

const FORMAT = 'zotero-link-attacher-settings';
const ITERATIONS = 310000;

// Which settings go into the backup, and where they are stored.
export const SYNC_KEYS = ['apiKey', 'libraryType', 'libraryId'];
export const LOCAL_KEYS = ['aiProvider', 'claudeApiKey', 'claudeModel', 'claudeModelList', 'claudeModelCaps', 'ollamaUrl', 'ollamaModel', 'lastCollection', 'gestureRoom', 'gestureMap', 'gestureTags', 'shelf'];

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/** Encrypt a settings object. Returns the backup file's JSON text. */
export async function encryptSettings(settings, password) {
  if (!password || password.length < 8) throw new Error('Use a password of at least 8 characters.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, ITERATIONS);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(settings)));
  return JSON.stringify({
    format: FORMAT,
    version: 1,
    created: new Date().toISOString(),
    note: 'Encrypted settings for the Zotero Link Attacher extension. Import them on its settings page with your password.',
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: ITERATIONS, salt: b64(salt) },
    cipher: { name: 'AES-GCM', iv: b64(iv) },
    data: b64(data)
  }, null, 2);
}

/** Decrypt a backup file's JSON text. Returns the settings object. */
export async function decryptSettings(text, password) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('This is not a settings backup file.');
  }
  if (file?.format !== FORMAT || !file.data || !file.kdf?.salt || !file.cipher?.iv) throw new Error('This is not a settings backup file.');
  const key = await deriveKey(password, unb64(file.kdf.salt), file.kdf.iterations || ITERATIONS);
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(file.cipher.iv) }, key, unb64(file.data));
  } catch {
    throw new Error('Wrong password (or the file was changed).');
  }
  return JSON.parse(new TextDecoder().decode(plain));
}
