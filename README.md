# Golden Touch

Website for Golden Touch, a cleaning service for homes, businesses and whole buildings. Customers call, text or request a quote visit. Built by JX Labs.

**Status:** demo. Requests save to a private Google Sheet and send an email alert.

## Files

| File | What it does |
| --- | --- |
| `index.html` | The page |
| `styles.css` | Colors, fonts and layout, desktop and phone |
| `app.js` | The gold room, calendar and request form |
| `config.js` | Phone number, city and links. Change them here |
| `owner-app/` | The owner's private app, see below |
| `apps-script/` | Copy of the script inside the Google Sheet. It saves requests, sends alerts and shares booked days |

## Run it on your computer

Open `index.html` in a browser. There is nothing to install.

## Owner app

`owner-app/` is the owner's private page: Requests and Calendar. It is a second script project attached to the same Sheet, kept apart from `apps-script/` so the public link has no owner controls behind it. It saves everything to the Sheet, and the website reads booked days from the same Sheet. Never put its link in this repo.

`owner/` is a small opener page that gives the app a proper Home Screen icon, since Google's page can't have one. The app's link arrives after the `#` and is checked against a fingerprint. If the app ever gets a new link, update `FINGERPRINT` with the SHA-256 of the new deployment ID.

## How days get booked

Any date on the Calendar tab shows as booked on the site. Setting a request's Status to Accepted, Booked or Done adds its day there (the Visit date, or the preferred day if that is empty). Any other status takes it off again.

## Customer emails

Customers get one email when their request arrives and one when its Status becomes Accepted. The second one runs from a trigger in the script project (Triggers > `emailWhenAccepted`, from spreadsheet, on edit). What was sent is noted in the Customer emails column. Replies go to the first address in Settings.

## Phone notifications

`owner/` asks the phone for permission and sends its notification address to the website's script, which puts it in the Sheet's hidden Devices tab. The phone gets nothing until the owner taps Turn on in her app. Then `apps-script/Push.gs` sends the notification when a request arrives or changes. The private key is created and kept in the script's properties. iPhones only allow this from the Home Screen icon with Open as Web App on.

## Changing the script

Edit it in the Sheet under Extensions > Apps Script, then Deploy > Manage deployments > Edit > New version. That keeps the same link. Copy the change into `apps-script/` too.

## Before launch

- [ ] Real phone number and city in `config.js`
- [ ] Real photos in place of the photo blocks
- [ ] Real Google reviews in place of the samples
- [x] Connect the Google Sheet and put its link in `requestUrl`
- [x] Show real booked days in place of the sample ones
- [ ] Point alerts at the owner (Settings tab in the Sheet)
- [ ] Remove the `noindex` line in `index.html` so Google can list the site
- [ ] Add privacy and terms pages

## Rules for this repo

- Never commit passwords, keys, or customer names, phones or addresses.
- Keep it simple, on phones most of all.
