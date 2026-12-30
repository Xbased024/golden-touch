// Everything about Golden Touch that is still to be confirmed lives here.
// Change a value once and it updates everywhere on the page.
window.GOLDEN_TOUCH = {
  phone: "(555) 010-0199",        // placeholder until Roy sends the real number
  city: "[your city]",            // placeholder
  googleReviewUrl: "",            // Google review link, once the Business Profile exists
  // Apps Script web app that saves requests to the Google Sheet. Empty = demo mode, nothing is sent
  requestUrl: "https://script.google.com/macros/s/AKfycbxp57IyfoWqKm8b3nyrfQinrEfSpaABT6UlrMMY2pPfytleUzuhCsXYxUYgCzuDTiVe/exec",
  monthsAhead: 3,                 // how many months ahead people can pick
  sampleBookedWeekdays: [2, 3],   // demo mode only: shows some Tuesdays and Wednesdays as booked
};
