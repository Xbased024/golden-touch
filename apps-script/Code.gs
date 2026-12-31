/**
 * Golden Touch: saves quote requests from the website to this Sheet, alerts the owner,
 * and emails the customer when a request is received and when it is accepted.
 * The website can only send a request and ask which days are booked. A phone with the owner's
 * private app link can also ask for notifications (Push.gs).
 * It never receives names, phones or addresses.
 */
const TIME_ZONE = "America/Chicago";
const MONTHS_AHEAD = 3;          // keep the same as monthsAhead in config.js
const MAX_REQUESTS_PER_HOUR = 30; // stops a spam flood from filling the Sheet and inbox

const MAX_EMAILS_PER_ADDRESS = 3; // confirmations to one address in 6 hours, so nobody can use the form to flood an inbox
const SAVE_FOR_ALERTS = 25;       // customer confirmations stop when this few emails are left today, so owner alerts still send

const CHOICES = {
  place: ["Home", "Business"],
  reach: ["Text", "Call"],
  time: ["Any time", "Morning", "Afternoon", "Evening"],
  size: ["Not sure", "Small, a few rooms", "Medium, one floor", "Large, several floors"],
};

/** The website asks which days are booked. The owner's opener page asks for the public notification key. */
function doGet(e) {
  try {
    if (e && e.parameter && e.parameter.push) return reply({ ok: true, key: pushKeys().publicKey });
    return reply({ ok: true, booked: bookedDays() });
  } catch (err) {
    console.error(err);
    return reply({ ok: false, error: "server" });
  }
}

/** The website sends a quote request. */
function doPost(e) {
  let input;
  try {
    input = JSON.parse(e.postData.contents);
  } catch (err) {
    return reply({ ok: false, error: "invalid" });
  }
  if (input && input.app) return reply(addPhone(input));

  const checked = checkRequest(input);
  if (checked.error) return reply({ ok: false, error: checked.error, field: checked.field });
  const request = checked.request;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return reply({ ok: false, error: "busy" });
  try {
    const cache = CacheService.getScriptCache();

    // The website sends the same key when a customer edits a request they just sent
    const memory = "request-" + checked.key;
    const contents = JSON.stringify(request);
    const before = JSON.parse(cache.get(memory) || "null");
    if (before && before.contents === contents) return reply({ ok: true, emailed: before.emailed }); // double tap, already saved

    if (bookedDays().indexOf(request.day) !== -1) return reply({ ok: false, error: "booked" });

    const hourKey = "count-" + Utilities.formatDate(new Date(), TIME_ZONE, "yyyyMMddHH");
    const count = Number(cache.get(hourKey) || 0);
    if (count >= MAX_REQUESTS_PER_HOUR) return reply({ ok: false, error: "busy" });

    // An edit updates the same row, unless the owner has already acted on it
    const oldRow = before ? openRow(before.id) : 0;
    request.id = oldRow ? before.id : newId();
    const row = saveRequest(request, oldRow);
    cache.put(hourKey, String(count + 1), 3700);
    const remember = (emailed) => cache.put(memory, JSON.stringify({ id: request.id, contents: contents, emailed: emailed }), 21600);
    remember(false);

    // The request is safe in the Sheet by now, so an email problem must not show the customer an error
    try {
      sendAlert(request, Boolean(oldRow));
    } catch (err) {
      console.error(err);
      setCell(row, "Owner notes", "The email alert for this request did not send.");
    }

    // Customers hear back on the first send, and again only if a change makes that email wrong
    let emailed = Boolean(before && before.emailed && oldRow);
    const old = oldRow ? JSON.parse(before.contents) : null;
    if (!emailed || ["day", "time", "reach", "phone", "email"].some((k) => old[k] !== request[k])) {
      try {
        emailed = sendReceived(request, Boolean(old && before.emailed), cache);
        if (emailed) logCustomerEmail(row, "Received");
      } catch (err) {
        emailed = false;
        console.error(err);
      }
      if (!emailed) logCustomerEmail(row, "Received email did not send");
    }
    remember(emailed);

    try {
      const day = Utilities.formatDate(new Date(request.day + "T12:00:00Z"), "UTC", "EEEE, MMMM d");
      const who = request.name.slice(0, 60);
      if (oldRow) notifyPhones(who + " changed their request", day + ". Open the app to see it.");
      else notifyPhones("New quote request", who + ", " + day);
    } catch (err) {
      console.error(err);
    }
    return reply({ ok: true, emailed: emailed });
  } catch (err) {
    console.error(err);
    return reply({ ok: false, error: "server" });
  } finally {
    lock.releaseLock();
  }
}

/** Checks every entry again here, because anyone can send anything to this address. */
function checkRequest(input) {
  if (!input || typeof input !== "object") return { error: "invalid" };
  const text = (key, max) => String(input[key] == null ? "" : input[key]).trim().slice(0, max);
  const bad = (field) => ({ error: "invalid", field: field });

  if (text("website", 200)) return bad("website"); // spam trap
  for (const key of ["place", "reach", "time"]) {
    if (CHOICES[key].indexOf(text(key, 40)) === -1) return bad(key);
  }
  const request = {
    place: text("place", 40),
    reach: text("reach", 40),
    time: text("time", 40),
    name: text("name", 80).replace(/\s+/g, " "),
    address: text("address", 200).replace(/\s+/g, " "),
    notes: text("notes", 1000),
    business: "",
    size: "",
  };
  if (!request.name) return bad("name");
  if (!request.address) return bad("address");

  const digits = text("phone", 40).replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  if (digits.length !== 10) return bad("phone");
  request.phone = digits;

  request.email = text("email", 120);
  if (!isEmail(request.email)) return bad("email");

  if (request.place === "Business") {
    request.business = text("business", 120).replace(/\s+/g, " ");
    request.size = text("size", 40);
    if (!request.business) return bad("business");
    if (CHOICES.size.indexOf(request.size) === -1) return bad("size");
  }

  // A real day, after today, inside the months the website shows
  request.day = text("day", 20);
  const parts = request.day.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!parts) return bad("day");
  const day = new Date(Date.UTC(+parts[1], +parts[2] - 1, +parts[3]));
  if (day.toISOString().slice(0, 10) !== request.day) return bad("day");
  const today = Utilities.formatDate(new Date(), TIME_ZONE, "yyyy-MM-dd");
  const last = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) + MONTHS_AHEAD, 0)).toISOString().slice(0, 10);
  if (request.day <= today || request.day > last) return bad("day");

  const key = text("key", 64);
  if (!/^[\w-]{8,64}$/.test(key)) return bad("key");
  return { request: request, key: key };
}

/** Every date in the Calendar tab from today on, as 2027-01-05. Dates only, nothing else. */
function bookedDays() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = book.getSheetByName("Calendar");
  if (sheet.getLastRow() < 2) return [];
  const zone = book.getSpreadsheetTimeZone();
  const today = Utilities.formatDate(new Date(), TIME_ZONE, "yyyy-MM-dd");
  const days = {};
  sheet.getRange(2, columnOf(sheet, "Date"), sheet.getLastRow() - 1, 1).getValues().forEach((row) => {
    if (!isDate(row[0])) return;
    const day = Utilities.formatDate(row[0], zone, "yyyy-MM-dd");
    if (day >= today) days[day] = true;
  });
  return Object.keys(days).sort();
}

/** The row of a request that is still New, or 0. */
function openRow(id) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Requests");
  if (sheet.getLastRow() < 2) return 0;
  const count = sheet.getLastRow() - 1;
  const ids = sheet.getRange(2, columnOf(sheet, "ID"), count, 1).getValues();
  const statuses = sheet.getRange(2, columnOf(sheet, "Status"), count, 1).getValues();
  for (let i = 0; i < count; i++) {
    if (ids[i][0] === id) return statuses[i][0] === "New" ? i + 2 : 0;
  }
  return 0;
}

/** Writes the request to the Requests tab, matching columns by their header. Without a row, adds a new one. */
function saveRequest(request, oldRow) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Requests");
  const values = {
    "Received": Utilities.formatDate(new Date(), TIME_ZONE, "yyyy-MM-dd HH:mm:ss"),
    "ID": request.id,
    "Status": "New",
    "Name": plain(request.name),
    "Phone": phoneText(request.phone),
    "Email": plain(request.email),
    "Contact by": request.reach,
    "Home or business": request.place,
    "Business name": plain(request.business),
    "Size": request.size,
    "Address or ZIP": plain(request.address),
    "Preferred day": request.day,
    "Best time": request.time,
    "Customer notes": plain(request.notes),
  };
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  if (oldRow) {
    // Only the customer's own columns change, so the owner's notes stay
    headers.forEach((h, i) => { if (h in values && h !== "Received") sheet.getRange(oldRow, i + 1).setValue(values[h]); });
    return oldRow;
  }
  const row = sheet.getLastRow() + 1;
  sheet.getRange(row, 1, 1, headers.length).setValues([headers.map((h) => (h in values ? values[h] : ""))]);
  return row;
}

/** Google runs this when someone edits the Sheet by hand. The owner app will call syncCalendar itself. */
function onEdit(e) {
  const sheet = e.range.getSheet();
  if (sheet.getName() !== "Requests") return;
  const first = e.range.getColumn();
  const touched = (header) => {
    const column = columnOf(sheet, header);
    return column >= first && column < first + e.range.getNumColumns();
  };
  const dateChanged = touched("Visit date") || touched("Preferred day");
  if (!touched("Status") && !dateChanged) return;
  const start = Math.max(e.range.getRow(), 2);
  const end = Math.min(e.range.getRow() + e.range.getNumRows() - 1, sheet.getLastRow());
  for (let row = start; row <= end; row++) syncCalendar(row, dateChanged);
}

/**
 * Keeps the Calendar tab in step with one request.
 * Accepted, Booked and Done hold the day. Any other status opens it back up.
 * Uses the Visit date, or the customer's preferred day when there is no Visit date.
 */
function syncCalendar(row, dateChanged) {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const requests = book.getSheetByName("Requests");
  const calendar = book.getSheetByName("Calendar");
  const headers = requests.getRange(1, 1, 1, requests.getLastColumn()).getValues()[0];
  const cells = requests.getRange(row, 1, 1, headers.length).getValues()[0];
  const get = (header) => cells[headers.indexOf(header)];
  const id = get("ID");
  if (!id) return;

  const names = calendar.getRange(1, 1, 1, calendar.getLastColumn()).getValues()[0];
  const col = (header) => names.indexOf(header);
  const entries = calendar.getRange(1, 1, calendar.getLastRow(), names.length).getValues();
  const found = entries.findIndex((r, i) => i > 0 && r[col("Request ID")] === id && r[col("Type")] === "Quote visit");
  const zone = book.getSpreadsheetTimeZone();
  const dayOf = (value) => (isDate(value) ? Utilities.formatDate(value, zone, "yyyy-MM-dd") : "");

  if (["Accepted", "Booked", "Done"].indexOf(get("Status")) === -1) {
    // Visits that already happened stay on the Calendar as history
    const today = Utilities.formatDate(new Date(), TIME_ZONE, "yyyy-MM-dd");
    if (found > 0 && !(dayOf(entries[found][col("Date")]) < today)) {
      calendar.deleteRow(found + 1);
      book.toast("The day is open again on the website.", "Calendar updated");
    }
    return;
  }

  const date = isDate(get("Visit date")) ? get("Visit date") : get("Preferred day");
  if (!isDate(date)) {
    book.toast("Add a Visit date so the day shows as booked.", "No date yet");
    return;
  }
  if (found > 0) {
    // Already there. Only move it when the date changed here, so a move made on the Calendar tab sticks
    if (!dateChanged || dayOf(entries[found][col("Date")]) === dayOf(date)) return;
    calendar.getRange(found + 1, col("Date") + 1).setValue(date);
  } else {
    const values = {
      "Date": date,
      "Time": get("Best time") === "Any time" ? "" : get("Best time"),
      "Type": "Quote visit",
      "Request ID": id,
      "Customer": plain(String(get("Business name") || get("Name"))),
    };
    calendar.getRange(calendar.getLastRow() + 1, 1, 1, names.length).setValues([names.map((h) => (h in values ? values[h] : ""))]);
  }
  const clash = entries.some((r, i) => i > 0 && i !== found && dayOf(r[col("Date")]) === dayOf(date));
  const shown = Utilities.formatDate(date, zone, "EEEE, MMMM d");
  book.toast(shown + (clash ? " already had something on the Calendar. Check that both fit." : " now shows as booked on the website."), "Calendar updated");
}

function sendAlert(request, isEdit) {
  const title = isEdit ? "Changed quote request" : "New quote request";
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const to = setting("Send alerts to");
  if (!to) throw new Error("No alert email in the Settings tab");
  const day = Utilities.formatDate(new Date(request.day + "T12:00:00Z"), "UTC", "EEEE, MMMM d");
  const link = (request.reach === "Text" ? "sms:" : "tel:") + "+1" + request.phone;
  const lines = [
    ["Day", day],
    ["Best time", request.time],
    ["Name", request.name],
    ["Phone", phoneText(request.phone)],
    ["Email", request.email],
    ["Contact by", request.reach],
    ["Cleaning", request.place + (request.business ? ": " + request.business + " (" + request.size + ")" : "")],
    ["Address or ZIP", request.address],
    ["Notes", request.notes || "None"],
  ];
  const cell = "padding:8px 12px 8px 0;border-bottom:1px solid #eee3c4;vertical-align:top;";
  const html =
    '<div style="font:16px Arial,sans-serif;color:#2b2416;max-width:520px">' +
    '<h2 style="margin:0 0 12px">' + title + "</h2>" +
    '<table style="border-collapse:collapse;width:100%">' +
    lines.map((l) => '<tr><td style="' + cell + 'color:#6a624f">' + escapeHtml(l[0]) + '</td><td style="' + cell + '"><b>' +
      escapeHtml(l[1]).replace(/\n/g, "<br>") + "</b></td></tr>").join("") +
    "</table>" +
    '<p style="margin:20px 0"><a href="' + link + '" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#e2b13c;color:#2b2416;font-weight:bold;text-decoration:none">' +
    request.reach + " " + phoneText(request.phone) + "</a></p>" +
    '<p><a href="' + book.getUrl() + '" style="color:#8a6512">Open the Sheet</a> (request ' + request.id + ")</p></div>";
  MailApp.sendEmail({
    to: to,
    replyTo: request.email,
    subject: title + ": " + request.name + ", " + day,
    body: lines.map((l) => l[0] + ": " + l[1]).join("\n") + "\n\nOpen the Sheet: " + book.getUrl() + "\nRequest " + request.id,
    htmlBody: html,
    name: "Golden Touch website",
  });
}

/** Tells the customer their request arrived. Returns true if it was sent. */
function sendReceived(request, isChange, cache) {
  const addressKey = "mail-" + request.email.toLowerCase();
  const sent = Number(cache.get(addressKey) || 0);
  if (sent >= MAX_EMAILS_PER_ADDRESS || MailApp.getRemainingDailyQuota() <= SAVE_FOR_ALERTS) return false;
  const day = Utilities.formatDate(new Date(request.day + "T12:00:00Z"), "UTC", "EEEE, MMMM d");
  sendToCustomer(request.email, request.name, {
    subject: (isChange ? "We updated your request for " : "We got your request for ") + day,
    heading: isChange ? "We updated your request" : "We got your request",
    lines: [
      "Thanks for asking Golden Touch for a quote. We'll " + verb(request.reach) + " you soon to set up the visit.",
      "Your visit isn't confirmed yet. We'll email you again once it's accepted.",
    ],
    details: [["Day you picked", day], ["Best time", request.time], ["We'll " + verb(request.reach), phoneText(request.phone)]],
  });
  cache.put(addressKey, String(sent + 1), 21600);
  return true;
}

/**
 * Emails the customer when their request is accepted. Runs from an "On edit" trigger set up under Triggers,
 * because the built-in onEdit is not allowed to send email. The owner app will call sendAccepted itself.
 */
function emailWhenAccepted(e) {
  const sheet = e.range.getSheet();
  if (sheet.getName() !== "Requests") return;
  const status = columnOf(sheet, "Status");
  const first = e.range.getColumn();
  if (status < first || status >= first + e.range.getNumColumns()) return;
  const start = Math.max(e.range.getRow(), 2);
  const end = Math.min(e.range.getRow() + e.range.getNumRows() - 1, sheet.getLastRow());
  for (let row = start; row <= end; row++) sendAccepted(row);
}

/** Sends one "accepted" email per request and day, and notes it in the Customer emails column. */
function sendAccepted(row) {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = book.getSheetByName("Requests");
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw new Error("Busy, accepted email not sent for row " + row);
  try {
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const cells = sheet.getRange(row, 1, 1, headers.length).getValues()[0];
    const get = (header) => cells[headers.indexOf(header)];
    if (get("Status") !== "Accepted") return;

    const email = String(get("Email")).trim();
    if (!isEmail(email)) {
      book.toast("No email address on this request, so the customer was not emailed.", "Not emailed");
      return;
    }
    const zone = book.getSpreadsheetTimeZone();
    const date = isDate(get("Visit date")) ? get("Visit date") : get("Preferred day");
    if (!isDate(date)) return; // the Calendar pop-up already asks for a date
    const day = Utilities.formatDate(date, zone, "yyyy-MM-dd");
    if (day < Utilities.formatDate(new Date(), TIME_ZONE, "yyyy-MM-dd")) return;

    const note = "Accepted for " + Utilities.formatDate(date, zone, "MMM d, yyyy");
    if (String(get("Customer emails")).split("; ").indexOf(note) !== -1) return;

    const longDay = Utilities.formatDate(date, zone, "EEEE, MMMM d");
    const reach = get("Contact by");
    try {
      sendToCustomer(email, String(get("Name")), {
        subject: "Your quote visit on " + longDay + " is accepted",
        heading: "Your request is accepted",
        lines: [
          "We're planning to come by on " + longDay + ". We'll " + verb(reach) + " you to set the time.",
          "We'll look at the space and give you a price in person.",
        ],
        details: [["Day", longDay], ["Address or ZIP", String(get("Address or ZIP"))], ["We'll " + verb(reach), String(get("Phone"))]],
      });
      logCustomerEmail(row, note);
      book.toast("We emailed " + email + ".", "Customer notified");
    } catch (err) {
      console.error(err);
      logCustomerEmail(row, "Accepted email did not send");
      book.toast("The email to the customer did not send. Let them know yourself.", "Not emailed");
    }
  } finally {
    lock.releaseLock();
  }
}

/** One look for every customer email. Replies go to the owner. */
function sendToCustomer(to, name, mail) {
  const hello = greeting(name);
  const change = "Need to change something? Just reply to this email.";
  const cell = "padding:8px 12px 8px 0;border-bottom:1px solid #eee3c4;vertical-align:top;";
  const p = (text) => '<p style="margin:0 0 14px;line-height:1.5">' + escapeHtml(text) + "</p>";
  MailApp.sendEmail({
    to: to,
    replyTo: setting("Send alerts to").split(",")[0].trim(),
    name: "Golden Touch",
    subject: mail.subject,
    body: [hello].concat(mail.lines, mail.details.map((d) => d[0] + ": " + d[1]).join("\n"), change, "Golden Touch").join("\n\n"),
    htmlBody:
      '<div style="font:16px Arial,sans-serif;color:#2b2416;max-width:520px">' +
      '<div style="height:6px;border-radius:999px;background:#e2b13c;margin:0 0 20px"></div>' +
      '<h2 style="margin:0 0 16px">' + escapeHtml(mail.heading) + "</h2>" +
      p(hello) + mail.lines.map(p).join("") +
      '<table style="border-collapse:collapse;width:100%;margin:0 0 18px">' +
      mail.details.map((d) => '<tr><td style="' + cell + 'color:#6a624f">' + escapeHtml(d[0]) + '</td><td style="' + cell + '"><b>' + escapeHtml(d[1]) + "</b></td></tr>").join("") +
      "</table>" + p(change) + p("Golden Touch") + "</div>",
  });
}

/** Notes what was sent. A problem here never stops a request that is already saved. */
function logCustomerEmail(row, note) {
  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Requests");
    const cell = sheet.getRange(row, columnOf(sheet, "Customer emails"));
    const before = String(cell.getValue());
    if (before.split("; ").indexOf(note) === -1) cell.setValue(before ? before + "; " + note : note);
  } catch (err) {
    console.error(err);
  }
}

/* Small helpers */

/** One plain address only: no spaces, commas or brackets, so it can never become a list of people. */
function isEmail(value) {
  return /^[^\s@,;:<>()"\\[\]]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value) && value.length <= 120;
}

/** Uses the first name only when it is just a name, so nobody can put a message or link in our emails. */
function greeting(name) {
  const first = String(name).trim().split(/\s+/)[0];
  return /^[\p{L}'’-]{1,20}$/u.test(first) ? "Hi " + first + "," : "Hi,";
}

function verb(reach) {
  return reach === "Call" ? "call" : "text";
}

function reply(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function setting(name) {
  const rows = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Settings").getDataRange().getValues();
  const found = rows.filter((r) => r[0] === name)[0];
  return found ? String(found[1]).trim() : "";
}

function columnOf(sheet, header) {
  const index = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].indexOf(header);
  if (index === -1) throw new Error("Column not found: " + header);
  return index + 1;
}

function setCell(row, header, value) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Requests");
  sheet.getRange(row, columnOf(sheet, header)).setValue(value);
}

function isDate(value) {
  return Object.prototype.toString.call(value) === "[object Date]";
}

function newId() {
  return "GT-" + Utilities.getUuid().slice(0, 6).toUpperCase();
}

function phoneText(digits) {
  return "(" + digits.slice(0, 3) + ") " + digits.slice(3, 6) + "-" + digits.slice(6);
}

/** Keeps typed text as text, so an entry like =1+1 can't run as a formula in the Sheet. */
function plain(value) {
  return /^[=+\-@']/.test(value) ? "'" + value : value;
}

function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
