/**
 * Golden Touch owner app. A private page where the owner answers requests and runs her calendar.
 * Everything is read from and saved to the Google Sheet. The website reads booked days from the same Sheet,
 * so a change made here shows up there the next time someone loads the page.
 *
 * This is a separate script project from the website's one, so the public link has no owner controls behind it.
 * Google only opens it for the accounts allowed in its deployment settings.
 */
const TIME_ZONE = "America/Chicago";

function doGet() {
  return HtmlService.createHtmlOutputFromFile("Index")
    .setTitle("Golden Touch")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

/** Everything the two screens need. Dates are sent as text, like 2027-01-14. */
function getState() {
  const requests = table("Requests");
  const calendar = table("Calendar");
  return {
    today: today(),
    requests: requests.rows.filter((r) => r["ID"]).map((r) => ({
      id: String(r["ID"]),
      received: r["Received"] ? r.shown["Received"] : "",
      status: String(r["Status"] || "New"),
      name: String(r["Name"]),
      phone: String(r["Phone"]).replace(/\D/g, ""),
      email: String(r["Email"]),
      reach: r["Contact by"] === "Call" ? "Call" : "Text",
      place: String(r["Home or business"]),
      business: String(r["Business name"]),
      size: String(r["Size"]),
      address: String(r["Address or ZIP"]),
      day: iso(r["Preferred day"]),
      time: String(r["Best time"]),
      notes: String(r["Customer notes"]),
      visit: iso(r["Visit date"]),
      replied: r["Reply sent"] === "Yes" ? "Yes" : r["Reply sent"] === "No" ? "No" : "",
      moved: wasMoved(r),
    })),
    calendar: calendar.rows.filter((r) => iso(r["Date"])).map((r) => ({
      key: entryKey(r),
      day: iso(r["Date"]),
      time: r.shown["Time"],
      type: String(r["Type"] || "Booked"),
      id: String(r["Request ID"]),
      customer: String(r["Customer"]),
      note: String(r["Note"]),
    })),
  };
}

/* What the owner can do. Each one saves to the Sheet, then returns a message and the fresh state. */

function acceptRequest(id, day, time) {
  return change(() => {
    needDay(day);
    const r = findRequest(id);
    if (r["Status"] !== "New") fail("This request was already answered.");
    setRequest(r, { "Status": "Accepted", "Visit date": day, "Reply sent": "No" });
    removeEntries(id, "Quote visit", true);
    addEntry({ day: day, time: cleanTime(time), type: "Quote visit", id: id, customer: r["Business name"] || r["Name"] });
    SpreadsheetApp.flush();
    const sent = emailAccepted(findRequest(id), day, cleanTime(time));
    return longDay(day) + " is booked." + (sent === "sent" ? " We emailed " + r["Name"] + "." : sent === "failed" ? " The email to " + r["Name"] + " did not send, so let them know yourself." : "");
  });
}

function declineRequest(id) {
  return change(() => {
    const r = findRequest(id);
    if (r["Status"] !== "New") fail("This request was already answered.");
    setRequest(r, { "Status": "Declined", "Reply sent": "No" });
    return "Declined. Let " + r["Name"] + " know when you can.";
  });
}

/** Puts a declined or canceled request back with the new ones. */
function reopenRequest(id) {
  return change(() => {
    const r = findRequest(id);
    if (["Declined", "Canceled", "Didn’t book"].indexOf(r["Status"]) === -1) fail("Only a declined or canceled request can go back to new.");
    setRequest(r, { "Status": "New", "Visit date": "", "Reply sent": "" });
    return r["Name"] + " is back in new requests.";
  });
}

function markReplied(id) {
  return change(() => {
    const r = findRequest(id);
    setRequest(r, { "Reply sent": "Yes" });
    return "Marked as done.";
  });
}

/** After the quote visit: they said yes, so the clean goes on the calendar. */
function bookClean(id, day, time) {
  return change(() => {
    needDay(day);
    const r = findRequest(id);
    if (r["Status"] !== "Accepted") fail("Only an accepted request can be booked for a clean.");
    setRequest(r, { "Status": "Booked" });
    addEntry({ day: day, time: cleanTime(time), type: "Clean", id: id, customer: r["Business name"] || r["Name"] });
    return "The clean is booked for " + longDay(day) + ".";
  });
}

function finishRequest(id, status) {
  return change(() => {
    const r = findRequest(id);
    const from = { "Done": "Booked", "Didn’t book": "Accepted" }[status];
    if (!from || r["Status"] !== from) fail("That can't be changed right now.");
    setRequest(r, { "Status": status, "Reply sent": "Yes" });
    if (status !== "Done") removeEntries(id, null, true);
    return status === "Done" ? "Marked as done. Nice work." : "Marked as didn't book.";
  });
}

function blockDay(day, note) {
  return change(() => {
    needDay(day);
    if (table("Calendar").rows.some((r) => iso(r["Date"]) === day && r["Type"] === "Day off")) return longDay(day) + " is already blocked.";
    addEntry({ day: day, type: "Day off", note: note });
    return longDay(day) + " is blocked off.";
  });
}

/** A job from someone who called or texted. */
function addJob(job) {
  return change(() => {
    needDay(job.day);
    if (["Quote visit", "Clean"].indexOf(job.type) === -1) fail("Pick a quote visit or a clean.");
    if (!String(job.customer || "").trim()) fail("Enter a name.");
    addEntry(job);
    return "Added to " + longDay(job.day) + ".";
  });
}

function moveEntry(key, day, time) {
  return change(() => {
    needDay(day);
    const entry = findEntry(key);
    const sheet = book().getSheetByName("Calendar");
    sheet.getRange(entry.row, columnOf(sheet, "Date")).setValue(day);
    sheet.getRange(entry.row, columnOf(sheet, "Time")).setValue(cleanTime(time));
    const r = entry["Request ID"] ? findRequest(entry["Request ID"], true) : null;
    if (r) setRequest(r, entry["Type"] === "Quote visit" ? { "Visit date": day, "Reply sent": "No" } : { "Reply sent": "No" });
    return "Moved to " + longDay(day) + "." + (r ? " Let " + r["Name"] + " know." : "");
  });
}

/** Cancels a visit or a clean, or opens a blocked day back up. */
function cancelEntry(key) {
  return change(() => {
    const entry = findEntry(key);
    const id = entry["Request ID"];
    book().getSheetByName("Calendar").deleteRow(entry.row);
    const day = iso(entry["Date"]);
    if (entry["Type"] === "Day off") return longDay(day) + " is no longer blocked.";
    const r = id ? findRequest(id, true) : null;
    const more = table("Calendar").rows.some((x) => id && x["Request ID"] === id && iso(x["Date"]) >= today());
    if (r && !more && ["Accepted", "Booked"].indexOf(r["Status"]) !== -1) {
      allowStatus("Canceled");
      setRequest(r, { "Status": "Canceled", "Reply sent": "No" });
      return "Canceled. Let " + r["Name"] + " know.";
    }
    return "Taken off the calendar.";
  });
}

/* Phones that get notifications. The website's script sends them, this only saves where to send. */

function hasDevice(endpoint) {
  const sheet = book().getSheetByName("Devices");
  return Boolean(sheet) && table("Devices").rows.some((r) => r["Endpoint"] === endpoint);
}

function saveDevice(device) {
  return change(() => {
    const d = device || {};
    const known = /^https:\/\/(web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)\/\S+$/;
    if (!known.test(d.endpoint) || d.endpoint.length > 1000 || !/^[\w-]{87}$/.test(d.key) || !/^[\w-]{22}$/.test(d.auth)) fail("This phone sent something unexpected, so it was not saved.");
    if (!hasDevice(d.endpoint)) {
      let sheet = book().getSheetByName("Devices");
      if (!sheet) {
        sheet = book().insertSheet("Devices", book().getNumSheets());
        sheet.getRange(1, 1, 1, 6).setValues([["Added", "Phone", "Endpoint", "Key", "Auth", "Last notification"]]).setFontWeight("bold");
        sheet.getRange(1, 1, sheet.getMaxRows(), 6).setNumberFormat("@");
        sheet.hideSheet();
      }
      const row = [Utilities.formatDate(new Date(), TIME_ZONE, "MMM d, yyyy h:mm a"), String(d.phone || "Phone").replace(/[^\w ]/g, "").slice(0, 30), d.endpoint, d.key, d.auth, ""];
      sheet.getRange(sheet.getLastRow() + 1, 1, 1, row.length).setValues([row]);
    }
    return "Notifications are on for this phone.";
  });
}

/* The email a customer gets when their request is accepted. Same wording as the one sent from the Sheet. */

function emailAccepted(r, day, time) {
  const email = String(r["Email"]).trim();
  if (!isEmail(email)) return "none";
  const note = "Accepted for " + shortDay(day);
  if (String(r["Customer emails"]).split("; ").indexOf(note) !== -1) return "already";
  const when = longDay(day) + (/\d/.test(time) ? " at " + time : "");
  const reach = verb(r["Contact by"]);
  try {
    sendToCustomer(email, String(r["Name"]), {
      subject: "Your quote visit on " + longDay(day) + " is accepted",
      heading: "Your request is accepted",
      lines: [
        "We're planning to come by on " + when + ". We'll " + reach + " you to " + (/\d/.test(time) ? "confirm." : "set the time."),
        "We'll look at the space and give you a price in person.",
      ],
      details: [["Day", longDay(day)]].concat(/\d/.test(time) ? [["Time", time]] : [], [["Address or ZIP", String(r["Address or ZIP"])], ["We'll " + reach, String(r["Phone"])]]),
    });
    logCustomerEmail(r, note);
    return "sent";
  } catch (err) {
    console.error(err);
    logCustomerEmail(r, "Accepted email did not send");
    return "failed";
  }
}

function sendToCustomer(to, name, mail) {
  const hello = greeting(name);
  const changeLine = "Need to change something? Just reply to this email.";
  const cell = "padding:8px 12px 8px 0;border-bottom:1px solid #eee3c4;vertical-align:top;";
  const p = (text) => '<p style="margin:0 0 14px;line-height:1.5">' + escapeHtml(text) + "</p>";
  MailApp.sendEmail({
    to: to,
    replyTo: setting("Send alerts to").split(",")[0].trim(),
    name: "Golden Touch",
    subject: mail.subject,
    body: [hello].concat(mail.lines, mail.details.map((d) => d[0] + ": " + d[1]).join("\n"), changeLine, "Golden Touch").join("\n\n"),
    htmlBody:
      '<div style="font:16px Arial,sans-serif;color:#2b2416;max-width:520px">' +
      '<div style="height:6px;border-radius:999px;background:#e2b13c;margin:0 0 20px"></div>' +
      '<h2 style="margin:0 0 16px">' + escapeHtml(mail.heading) + "</h2>" +
      p(hello) + mail.lines.map(p).join("") +
      '<table style="border-collapse:collapse;width:100%;margin:0 0 18px">' +
      mail.details.map((d) => '<tr><td style="' + cell + 'color:#6a624f">' + escapeHtml(d[0]) + '</td><td style="' + cell + '"><b>' + escapeHtml(d[1]) + "</b></td></tr>").join("") +
      "</table>" + p(changeLine) + p("Golden Touch") + "</div>",
  });
}

function logCustomerEmail(r, note) {
  const before = String(r["Customer emails"]);
  if (before.split("; ").indexOf(note) === -1) setRequest(r, { "Customer emails": before ? before + "; " + note : note });
}

/* Reading and writing the Sheet */

function book() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

/** Runs one change at a time. Messages made with fail() are shown to the owner as they are. */
function change(work) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, message: "Something else is still saving. Try again.", state: getState() };
  try {
    const message = work();
    SpreadsheetApp.flush();
    return { ok: true, message: message, state: getState() };
  } catch (err) {
    console.error(err);
    return { ok: false, message: err.forOwner ? err.message : "That did not save. Try again.", state: getState() };
  } finally {
    lock.releaseLock();
  }
}

function fail(message) {
  const err = new Error(message);
  err.forOwner = true;
  throw err;
}

/** A tab as a list of rows, each keyed by column header. */
function table(name) {
  const range = book().getSheetByName(name).getDataRange();
  const values = range.getValues();
  const shown = range.getDisplayValues();
  const headers = values[0];
  const rows = values.slice(1).map((cells, i) => {
    const r = { row: i + 2, shown: {} };
    headers.forEach((h, c) => { r[h] = cells[c]; r.shown[h] = shown[i + 1][c]; });
    return r;
  });
  return { headers: headers, rows: rows };
}

function findRequest(id, optional) {
  const r = table("Requests").rows.filter((x) => x["ID"] === id)[0];
  if (!r && !optional) fail("That request is no longer in the Sheet.");
  return r || null;
}

function setRequest(r, values) {
  const sheet = book().getSheetByName("Requests");
  Object.keys(values).forEach((h) => sheet.getRange(r.row, columnOf(sheet, h)).setValue(values[h]));
}

function entryKey(r) {
  return [r.row, iso(r["Date"]), r["Type"], r["Request ID"], r["Customer"]].join("|");
}

/** Finds a calendar entry even if rows moved since the page loaded, and stops if it is not clear which one was meant. */
function findEntry(key) {
  const rows = table("Calendar").rows;
  const exact = rows.filter((r) => entryKey(r) === key);
  if (exact.length === 1) return exact[0];
  const rest = (k) => k.slice(k.indexOf("|"));
  const same = rows.filter((r) => rest(entryKey(r)) === rest(key));
  if (same.length !== 1) fail("The calendar changed since you opened it. Try again.");
  return same[0];
}

function addEntry(entry) {
  const sheet = book().getSheetByName("Calendar");
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const values = {
    "Date": entry.day,
    "Time": cleanTime(entry.time),
    "Type": entry.type,
    "Request ID": entry.id || "",
    "Customer": plain(String(entry.customer || "").trim().slice(0, 120)),
    "Note": plain(String(entry.note || "").trim().slice(0, 500)),
  };
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, headers.length).setValues([headers.map((h) => (h in values ? values[h] : ""))]);
}

/** Takes a request's entries off the calendar. Past ones stay as history when onlyUpcoming is set. */
function removeEntries(id, type, onlyUpcoming) {
  const sheet = book().getSheetByName("Calendar");
  table("Calendar").rows
    .filter((r) => r["Request ID"] === id && (!type || r["Type"] === type) && !(onlyUpcoming && iso(r["Date"]) < today()))
    .reverse()
    .forEach((r) => sheet.deleteRow(r.row));
}

/** Adds a status to the dropdown in the Requests tab the first time it is needed. */
function allowStatus(status) {
  const sheet = book().getSheetByName("Requests");
  const column = columnOf(sheet, "Status");
  const rule = sheet.getRange(2, column).getDataValidation();
  if (!rule || rule.getCriteriaType() !== SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST) return;
  const list = rule.getCriteriaValues()[0];
  if (list.indexOf(status) !== -1) return;
  sheet.getRange(2, column, sheet.getMaxRows() - 1, 1).setDataValidation(rule.copy().requireValueInList(list.concat(status), true).build());
}

function columnOf(sheet, header) {
  const index = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].indexOf(header);
  if (index === -1) throw new Error("Column not found: " + header);
  return index + 1;
}

function setting(name) {
  const found = book().getSheetByName("Settings").getDataRange().getValues().filter((r) => r[0] === name)[0];
  return found ? String(found[1]).trim() : "";
}

/* Small helpers */

function today() {
  return Utilities.formatDate(new Date(), TIME_ZONE, "yyyy-MM-dd");
}

function isDate(value) {
  return Object.prototype.toString.call(value) === "[object Date]";
}

function iso(value) {
  return isDate(value) ? Utilities.formatDate(value, book().getSpreadsheetTimeZone(), "yyyy-MM-dd") : "";
}

function needDay(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(day + "T12:00:00Z").toISOString().slice(0, 10) !== day) fail("Pick a day.");
  if (day < today()) fail("Pick today or a later day.");
}

/** 14:30 becomes 2:30 PM. Words like Morning stay as they are. */
function cleanTime(time) {
  const text = String(time || "").trim().slice(0, 20);
  const clock = text.match(/^(\d{1,2}):(\d{2})$/);
  if (clock) return (Number(clock[1]) % 12 || 12) + ":" + clock[2] + (Number(clock[1]) < 12 ? " AM" : " PM");
  return text === "Any time" ? "" : plain(text);
}

function longDay(day) {
  return Utilities.formatDate(new Date(day + "T12:00:00Z"), "UTC", "EEEE, MMMM d");
}

function shortDay(day) {
  return Utilities.formatDate(new Date(day + "T12:00:00Z"), "UTC", "MMM d, yyyy");
}

/** True when the customer was emailed about one day and the visit is now on another. */
function wasMoved(r) {
  const visit = iso(r["Visit date"]);
  const log = String(r["Customer emails"]);
  return Boolean(visit) && log.indexOf("Accepted for ") !== -1 && log.indexOf("Accepted for " + shortDay(visit)) === -1;
}

function isEmail(value) {
  return /^[^\s@,;:<>()"\\[\]]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value) && value.length <= 120;
}

function greeting(name) {
  const first = String(name).trim().split(/\s+/)[0];
  return /^[\p{L}'’-]{1,20}$/u.test(first) ? "Hi " + first + "," : "Hi,";
}

function verb(reach) {
  return reach === "Call" ? "call" : "text";
}

/** Keeps typed text as text, so an entry like =1+1 can't run as a formula in the Sheet. */
function plain(value) {
  return /^[=+\-@']/.test(value) ? "'" + value : value;
}

function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
