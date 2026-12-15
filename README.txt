MAIL MERGE FILLER  v1.3.0
=========================
Fills the To / Subject / Body of a NEW message in Gmail, Outlook (web) and Proton Mail
from two spreadsheets. YOU still review each message and press Send yourself.

INSTALL (Chrome / Edge / Brave)
1. Unzip this folder.
2. Open  chrome://extensions   (Edge: edge://extensions)
3. Turn on "Developer mode" (top right).
4. Click "Load unpacked" and choose the unzipped "mail-merge-filler" folder.
5. Click the puzzle-piece icon in the toolbar and PIN "Mail Merge Filler".
   Clicking the icon opens the panel docked on the RIGHT side of the browser
   (like MetaMask / Chrome side panel). It stays open while you work. Needs Chrome 114+.

FILES
- Contacts file  : columns  name | email      (header row recommended)
- Messages file  : columns  title | description
  Formats: .xls  .xlsx  .csv
  Contact #1 is paired with message #1, contact #2 with message #2, ...
  If there are fewer messages than contacts, messages repeat from the top.

USE
1. Open Gmail / Outlook / Proton Mail and click "Compose / New message".
2. Click the extension icon, load both files (only once - they are remembered).
3. Click "Submit". To, Subject and Body are filled.
4. Review and click Send in the mail page.
5. The extension moves to the next contact automatically. Click "New message",
   click the extension icon, click "Submit" again. Repeat.
Prev / Skip / Restart / Clear buttons let you move around or reset.

AUTOMATION (optional, in the panel)
- "Auto-send after filling, then open a new message": Submit fills, clicks Send for you,
  then opens a fresh New message window.
- "Keep going through all remaining contacts": repeats the whole cycle with the delay you
  choose (min 5 s). Press Stop at any time. Keep the mail tab open while it runs.
- If a send fails, the run stops on that contact so nothing is skipped.

SENT LOG
- Every message sent is listed in the panel (newest first). When the last contact is done
  a "Completed" summary appears. "Download log" saves a CSV (#, name, email, subject, time).
- With fewer messages than contacts, messages are reused from the first one again.
  Restart / loading a new file / Clear also clears the log.

NOTES
- Existing body text (e.g. a signature) in the compose box is replaced.
- Gmail, Outlook and Proton change their page markup now and then. If a field stops
  filling, edit the SELECTORS block at the top of content.js.
- Be mindful of each provider's daily sending limits and of anti-spam laws
  (e.g. CAN-SPAM, GDPR): only message people who expect to hear from you.
