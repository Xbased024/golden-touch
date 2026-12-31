/**
 * Phone notifications for the owner app (standard Web Push, no outside service).
 * A phone asks to be added here and waits in the hidden Devices tab until the owner says yes in her app,
 * which only opens for her Google account. This file encrypts a short message for each phone she said yes to
 * and hands it to that phone's push service (Apple, Google, Mozilla or Microsoft).
 * The private key is made here on first use and stays in this script's properties.
 */
const PUSH_CONTACT = "https://xbased024.github.io/golden-touch/";
const PUSH_HOSTS = /^https:\/\/(web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)\//;

// Fingerprint of the owner app's private ID. Only a phone that has her link can ask to be added.
const APP_FINGERPRINT = "1fae84726a74bee04f4fc469b4e257f343047adcfa005569f94d7f8a220b3cc0";
const PHONE_COLUMNS = ["Added", "Phone", "Endpoint", "Key", "Auth", "Last notification", "Turned on"];
const MAX_WAITING_PHONES = 5;

/** Puts a phone on the waiting list. It gets nothing until the owner turns it on in her app. */
function addPhone(input) {
  const text = (value) => String(value == null ? "" : value);
  const print = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text(input.app).slice(0, 300)).map((b) => ((b + 256) % 256).toString(16).padStart(2, "0")).join("");
  const phone = input.phone || {};
  const endpoint = text(phone.endpoint), key = text(phone.key), auth = text(phone.auth);
  if (print !== APP_FINGERPRINT || !PUSH_HOSTS.test(endpoint) || /\s/.test(endpoint) || endpoint.length > 1000 || !/^[\w-]{87}$/.test(key) || !/^[\w-]{22}$/.test(auth)) return { ok: false, error: "invalid" };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: "busy" };
  try {
    const book = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = book.getSheetByName("Devices");
    if (!sheet) {
      sheet = book.insertSheet("Devices", book.getNumSheets());
      sheet.getRange(1, 1, sheet.getMaxRows(), PHONE_COLUMNS.length).setNumberFormat("@");
      sheet.hideSheet();
    }
    sheet.getRange(1, 1, 1, PHONE_COLUMNS.length).setValues([PHONE_COLUMNS]);
    const rows = sheet.getRange(1, 1, sheet.getLastRow(), PHONE_COLUMNS.length).getValues();
    const known = rows.filter((r, i) => i && r[2] === endpoint)[0];
    if (known) return { ok: true, on: known[6] === "Yes" };
    const waiting = rows.map((r, i) => (i && r[6] !== "Yes" ? i + 1 : 0)).filter(Boolean);
    if (waiting.length >= MAX_WAITING_PHONES) sheet.deleteRow(waiting[0]);
    const name = (/^(iPhone|iPad|Android phone|computer)$/.exec(text(phone.name)) || ["phone"])[0];
    const added = Utilities.formatDate(new Date(), TIME_ZONE, "MMM d, yyyy h:mm a");
    sheet.getRange(sheet.getLastRow() + 1, 1, 1, PHONE_COLUMNS.length).setValues([[added, name, endpoint, key, auth, "", ""]]);
    return { ok: true, on: false };
  } catch (err) {
    console.error(err);
    return { ok: false, error: "server" };
  } finally {
    lock.releaseLock();
  }
}

/** Sends a notification to every phone the owner turned on, and forgets phones that turned notifications off. */
function notifyPhones(title, body) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Devices");
  if (!sheet || sheet.getLastRow() < 2) return;
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, PHONE_COLUMNS.length).getValues();
  const message = JSON.stringify({ title: title, body: body });
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i][6] !== "Yes") continue;
    const device = { endpoint: String(rows[i][2]), key: String(rows[i][3]), auth: String(rows[i][4]) };
    let result;
    try {
      const code = sendPush(device, message);
      if (code === 404 || code === 410) { sheet.deleteRow(i + 2); continue; }
      result = code >= 200 && code < 300 ? "Sent" : "Refused (" + code + ")";
    } catch (err) {
      console.error(err);
      result = "Did not send";
    }
    sheet.getRange(i + 2, 6).setValue(result + " " + Utilities.formatDate(new Date(), TIME_ZONE, "MMM d, h:mm a"));
  }
}

function sendPush(device, message) {
  if (!PUSH_HOSTS.test(device.endpoint)) throw new Error("Unknown push service");
  const keys = pushKeys();
  const origin = device.endpoint.match(/^https:\/\/[^/]+/)[0];
  const response = UrlFetchApp.fetch(device.endpoint, {
    method: "post",
    contentType: "application/octet-stream",
    headers: {
      "Authorization": "vapid t=" + pushToken(origin, keys) + ", k=" + keys.publicKey,
      "Content-Encoding": "aes128gcm",
      "TTL": "86400",
      "Urgency": "high",
    },
    payload: signed(encryptPush(device, message, randomBytes(16), randomScalar())),
    muteHttpExceptions: true,
  });
  const code = response.getResponseCode();
  if (code >= 300) console.error("Push refused: " + code + " " + response.getContentText().slice(0, 200));
  return code;
}

/** This site's key pair. The public half goes to the phone when notifications are turned on. */
function pushKeys() {
  const store = PropertiesService.getScriptProperties();
  let secret = store.getProperty("PUSH_PRIVATE_KEY");
  if (!secret) {
    secret = toBase64Url(toBytes(randomScalar()));
    store.setProperty("PUSH_PRIVATE_KEY", secret);
    store.deleteProperty("PUSH_PUBLIC_KEY");
  }
  let publicKey = store.getProperty("PUSH_PUBLIC_KEY");
  if (!publicKey) {
    publicKey = toBase64Url(pointBytes(multiply(toNumber(fromBase64Url(secret)), BASE_POINT)));
    store.setProperty("PUSH_PUBLIC_KEY", publicKey);
  }
  return { secret: toNumber(fromBase64Url(secret)), publicKey: publicKey };
}

/** Proves to the push service that the message comes from this site (RFC 8292). */
function pushToken(origin, keys) {
  const part = (data) => toBase64Url(textBytes(JSON.stringify(data)));
  const content = part({ typ: "JWT", alg: "ES256" }) + "." + part({ aud: origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: PUSH_CONTACT });
  return content + "." + toBase64Url(sign(sha256(textBytes(content)), keys.secret));
}

/** Encrypts a message so only the phone can read it (RFC 8291). */
function encryptPush(device, message, salt, scalar) {
  const phoneKey = fromBase64Url(device.key);
  const senderKey = pointBytes(multiply(scalar, BASE_POINT));
  const shared = toBytes(multiply(scalar, readPoint(phoneKey))[0]);
  const secret = hmac(hmac(fromBase64Url(device.auth), shared), textBytes("WebPush: info\0").concat(phoneKey, senderKey, [1]));
  const base = hmac(salt, secret);
  const key = hmac(base, textBytes("Content-Encoding: aes128gcm\0").concat([1])).slice(0, 16);
  const nonce = hmac(base, textBytes("Content-Encoding: nonce\0").concat([1])).slice(0, 12);
  return salt.concat([0, 0, 16, 0, senderKey.length], senderKey, aesGcm(key, nonce, textBytes(message).concat([2])));
}

/* P-256, the curve Web Push uses. Written with BigInt() because Apps Script has no built-in for it. */

const ZERO = BigInt(0), ONE = BigInt(1), TWO = BigInt(2), THREE = BigInt(3), EIGHT = BigInt(8);
const P = BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff");
const N = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
const B = BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b");
const BASE_POINT = [
  BigInt("0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296"),
  BigInt("0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5"),
];

function mod(a, m) {
  const r = a % m;
  return r < ZERO ? r + m : r;
}

function inverse(a, m) {
  let r0 = m, r1 = mod(a, m), t0 = ZERO, t1 = ONE;
  while (r1 > ZERO) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [t0, t1] = [t1, t0 - q * t1];
  }
  return mod(t0, m);
}

function doublePoint(p) {
  const [x, y, z] = p;
  if (z === ZERO || y === ZERO) return [ONE, ONE, ZERO];
  const d = mod(z * z, P), g = mod(y * y, P), b = mod(x * g, P);
  const a = mod(THREE * (x - d) * (x + d), P);
  const x3 = mod(a * a - EIGHT * b, P);
  return [x3, mod(a * (BigInt(4) * b - x3) - EIGHT * g * g, P), mod((y + z) * (y + z) - g - d, P)];
}

function addPoints(p, q) {
  if (p[2] === ZERO) return q;
  if (q[2] === ZERO) return p;
  const z1 = mod(p[2] * p[2], P), z2 = mod(q[2] * q[2], P);
  const u1 = mod(p[0] * z2, P), u2 = mod(q[0] * z1, P);
  const s1 = mod(p[1] * z2 * q[2], P), s2 = mod(q[1] * z1 * p[2], P);
  if (u1 === u2) return s1 === s2 ? doublePoint(p) : [ONE, ONE, ZERO];
  const h = mod(u2 - u1, P), r = mod(s2 - s1, P), h2 = mod(h * h, P), h3 = mod(h * h2, P), v = mod(u1 * h2, P);
  const x3 = mod(r * r - h3 - TWO * v, P);
  return [x3, mod(r * (v - x3) - s1 * h3, P), mod(h * p[2] * q[2], P)];
}

function multiply(scalar, point) {
  let result = [ONE, ONE, ZERO];
  let step = [point[0], point[1], ONE];
  for (let k = scalar; k > ZERO; k = k / TWO) {
    if (k % TWO === ONE) result = addPoints(result, step);
    step = doublePoint(step);
  }
  const zi = inverse(result[2], P), zi2 = mod(zi * zi, P);
  return [mod(result[0] * zi2, P), mod(result[1] * zi2 * zi, P)];
}

function readPoint(bytes) {
  if (bytes.length !== 65 || bytes[0] !== 4) throw new Error("Bad phone key");
  const x = toNumber(bytes.slice(1, 33)), y = toNumber(bytes.slice(33));
  if (x >= P || y >= P || mod(y * y - (x * x * x - THREE * x + B), P) !== ZERO) throw new Error("Bad phone key");
  return [x, y];
}

function pointBytes(point) {
  return [4].concat(toBytes(point[0]), toBytes(point[1]));
}

function sign(hash, secret) {
  const z = toNumber(hash);
  while (true) {
    const k = randomScalar();
    const r = mod(multiply(k, BASE_POINT)[0], N);
    const s = mod(inverse(k, N) * (z + r * secret), N);
    if (r !== ZERO && s !== ZERO) return toBytes(r).concat(toBytes(s));
  }
}

function randomScalar() {
  while (true) {
    const n = toNumber(randomBytes(32));
    if (n > ZERO && n < N) return n;
  }
}

/** Random bytes from Google's secure ID generator, mixed with SHA-256. */
function randomBytes(count) {
  return sha256(textBytes([1, 2, 3, 4].map(() => Utilities.getUuid()).join(""))).slice(0, count);
}

/* AES-128-GCM */

const SBOX = (() => {
  const box = [];
  let p = 1, q = 1;
  do {
    p = p ^ ((p << 1) & 255) ^ (p & 128 ? 27 : 0);
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 255;
    if (q & 128) q ^= 9;
    const turn = (v, n) => ((v << n) | (v >> (8 - n))) & 255;
    box[p] = q ^ turn(q, 1) ^ turn(q, 2) ^ turn(q, 3) ^ turn(q, 4) ^ 99;
  } while (p !== 1);
  box[0] = 99;
  return box;
})();

function expandKey(key) {
  const w = key.slice();
  for (let i = 16, round = 1; i < 176; i += 4) {
    let t = w.slice(i - 4, i);
    if (i % 16 === 0) {
      t = [SBOX[t[1]] ^ round, SBOX[t[2]], SBOX[t[3]], SBOX[t[0]]];
      round = (round << 1) ^ (round & 128 ? 283 : 0);
    }
    for (let j = 0; j < 4; j++) w[i + j] = w[i + j - 16] ^ t[j];
  }
  return w;
}

function aesBlock(keys, block) {
  let s = block.map((b, i) => b ^ keys[i]);
  const dbl = (b) => ((b << 1) ^ (b & 128 ? 27 : 0)) & 255;
  for (let round = 1; round <= 10; round++) {
    const t = s.map((_, i) => SBOX[s[(i + 4 * (i % 4)) % 16]]);
    if (round < 10) {
      for (let c = 0; c < 16; c += 4) {
        const [a, b, d, e] = t.slice(c, c + 4), all = a ^ b ^ d ^ e;
        t[c] = a ^ all ^ dbl(a ^ b); t[c + 1] = b ^ all ^ dbl(b ^ d); t[c + 2] = d ^ all ^ dbl(d ^ e); t[c + 3] = e ^ all ^ dbl(e ^ a);
      }
    }
    s = t.map((b, i) => b ^ keys[16 * round + i]);
  }
  return s;
}

/** Returns the encrypted bytes followed by the 16-byte tag. */
function aesGcm(key, nonce, plainBytes) {
  const keys = expandKey(key);
  const counter = (n) => nonce.concat([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  const out = [];
  for (let i = 0, n = 2; i < plainBytes.length; i += 16, n++) {
    const pad = aesBlock(keys, counter(n));
    plainBytes.slice(i, i + 16).forEach((b, j) => out.push(b ^ pad[j]));
  }
  const h = toNumber(aesBlock(keys, new Array(16).fill(0)));
  const R = BigInt("0xe1000000000000000000000000000000");
  const gmul = (x) => {
    let z = ZERO, v = h;
    for (const bit of x.toString(2).padStart(128, "0")) {
      if (bit === "1") z ^= v;
      v = v % TWO === ONE ? (v / TWO) ^ R : v / TWO;
    }
    return z;
  };
  let y = ZERO;
  for (let i = 0; i < out.length; i += 16) {
    const block = out.slice(i, i + 16);
    y = gmul(y ^ toNumber(block.concat(new Array(16 - block.length).fill(0))));
  }
  y = gmul(y ^ BigInt(out.length * 8));
  const mask = aesBlock(keys, counter(1));
  return out.concat(toBytes(y, 16).map((b, i) => b ^ mask[i]));
}

/* Bytes. Google's functions use -128 to 127, everything above uses 0 to 255. */

function unsigned(bytes) { return Array.from(bytes, (b) => b & 255); }
function signed(bytes) { return bytes.map((b) => (b > 127 ? b - 256 : b)); }
function textBytes(text) { return unsigned(Utilities.newBlob(text).getBytes()); }
function sha256(bytes) { return unsigned(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, signed(bytes))); }
function hmac(key, bytes) { return unsigned(Utilities.computeHmacSha256Signature(signed(bytes), signed(key))); }
function toNumber(bytes) { return BigInt("0x" + bytes.map((b) => b.toString(16).padStart(2, "0")).join("")); }
function toBytes(number, length) { return number.toString(16).padStart((length || 32) * 2, "0").match(/../g).map((h) => parseInt(h, 16)); }
function toBase64Url(bytes) { return Utilities.base64EncodeWebSafe(signed(bytes)).replace(/=+$/, ""); }
function fromBase64Url(text) { return unsigned(Utilities.base64DecodeWebSafe(text + "=".repeat((4 - (text.length % 4)) % 4))); }
