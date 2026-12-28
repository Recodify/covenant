# ChatGPT Organiser

A Chromium Manifest V3 extension that adds local organisation to ChatGPT. **Organise** in the ChatGPT header and the browser toolbar both open a dedicated extension window for the current tab.
When ChatGPT has no recognised header, **Organise** appears near the lower-right corner. Conversation links open in the
original ChatGPT tab using native routes.

## Install and use

1. In Chrome or another Chromium browser, open `chrome://extensions`, enable **Developer mode**, and choose **Load
   unpacked**. Select the repository’s `extension/` directory.
2. Open or reload `https://chatgpt.com`. Open the organiser and create a local profile named for the current account
   and workspace. Choose that profile when you open the organiser again.
3. Open a conversation, Project, or the native history sidebar, then use **Add visible chats**. Expand the sidebar or
   open older conversations to catalogue additional links. You can also import metadata from a ChatGPT data export.
4. Use the star button on a row, or select rows to set stars, tags, a state or a folder. Enter a concise summary on a
   single selected row. Select column headers to sort, and use **Settings** to choose the visible columns and time format.

Create a folder with **+**. Choose a native Project or **General**, and optionally a parent. Choose an existing folder
to rename it, change its parent, reorder it within its siblings or delete it. Deleting a folder promotes its immediate
children and files its direct conversations in the parent folder or under **Unfiled** at the root. Drag a conversation
title onto a folder to file it. The **Move to folder** operation on selected rows provides the same result by keyboard,
and **Unfiled** removes an assignment. Selecting across pages preserves the selection until you clear it.

## Metadata sources

| Field | Source and behaviour |
| --- | --- |
| Conversation identifier and link | Native ChatGPT routes with stable conversation IDs, or IDs from an imported ChatGPT archive. |
| Title and Project | Rendered links and explicit Project routes, or ChatGPT export fields. A bare conversation URL leaves Project membership unknown. |
| Created and last modified | ChatGPT export metadata. Cataloguing a link never supplies these dates. |
| Message timestamp | Explicit creation metadata on a rendered, identified message, or a timestamp from the export matched by conversation ID and message ID. Missing timestamps are omitted. |
| Message count and length | Visible user/assistant messages on the exported current branch. Length is elapsed time between its first and last visible messages. Both refer to the export snapshot. |
| Summary | User-entered text. Empty summaries appear as **Unknown**. |
| Folders, tags, stars and states | Local profile data. Project folders accept conversations with observed membership in that Project. General folders accept chats with unknown or no Project membership. |

A stronger Project observation can clear a virtual folder assignment that no longer matches. Imported metadata represents
the export snapshot. An older archive cannot replace newer known conversation dates or branch stats. Lifecycle states
start with Active, Pending, Done and Reference. Settings supports adding, renaming and deleting states in each profile.

### ChatGPT data export

Use ChatGPT **Settings → Data Controls → Export Data** if your account supports it. Extract the archive on your device.
In the organiser’s **Settings**, use **Import ChatGPT metadata** to choose the conversations JSON file or its numbered
parts. Importing explicitly opts in to local parsing of the selected files. The importer projects identifiers, titles,
Project references, dates and branch structure. It does not retain message text or attachment data. Individual JSON
files up to 100 MiB are accepted. Export layouts are treated as an external contract and invalid files produce a
visible error. ChatGPT describes account availability and its export process in its help centre.
[Exporting your ChatGPT history and data](https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data)

## Isolation and portable backups

Metadata lives in IndexedDB under the extension origin. Profiles are selected explicitly because ChatGPT does not expose
a supported account/workspace identifier to this integration. Use a distinct local profile for each account or workspace
and check that profile before cataloguing or importing. A separate Chrome profile provides a browser-enforced storage
boundary for different sign-ins. In-page badges and imported timestamps resolve only for the current conversation ID
when it is present in exactly one local profile. They are suppressed for ambiguous IDs.

**Download organiser backup** saves one versioned JSON file. **Restore organiser backup** on the profile picker
validates the version, references and native links before creating a separate profile. Backups provide device-to-device
portability. Keep them somewhere appropriate for their conversation titles and user-entered summaries. No background
sync is enabled.

### Backup JSON v1

The top-level object has `format: "chatgpt-organiser"`, `version: 1`, and a `profile` object. The profile holds:

- `id`, `provider`, `name` and `revision` for the local profile.
- `settings` containing `columns`, `time` and `showTimes`.
- `projects` keyed by native Project ID, with a title or null.
- Ordered `folders` with `id`, `name`, `parent` and `project`. A null parent is a root and a null Project is General.
- Ordered `states` with `id` and `name`.
- `chats` keyed by conversation ID. A chat has its native `path`, captured or imported fields, and local metadata.
  `created` and `modified` are Unix milliseconds, `duration` is elapsed milliseconds, and `times` maps message IDs
  to Unix milliseconds. An absent Project is unknown and an explicit null Project means no Project.

Captured titles and user summaries are metadata. The backup contains no chat transcript, authentication session,
attachments, or ChatGPT settings. Storage persists through browser restarts and extension updates under the same
installed extension identity. Export a backup before removing the extension or relocating an unpacked installation.

## Development and verification

```sh
npm test
npm run test:browser
# Set CHROMIUM_BIN=/path/to/chromium if Chromium is not discovered.
```

The tests use Node 22 or later and need no npm dependencies. Browser tests run a fresh Chromium profile and fulfil
ChatGPT document requests with fixture HTML via the Chrome DevTools Protocol. They do not use a signed-in account.
On hosts where Chromium’s sandbox is unavailable, `FIXTURE_CHROMIUM_NO_SANDBOX=1` runs only this local fixture with
the sandbox disabled. The normal extension does not require that option.

For integration maintenance, open **Settings → Integration diagnostics** on the page variant that changed. Record the
route type, rendered link and message ID counts, and launcher status. Update `extension/chatgpt.js` and the sanitised
fixture for selector or route changes. Keep provider-independent folder and state rules in `extension/lib/model.js`.
The extension-origin manager handles files, the worker serialises writes and `content.js` owns small DOM decorations.
The page launcher remounts when the header changes. The browser toolbar also opens the manager. Test an unpacked
development build before separately authorising any release.

The installed extension has no API permissions and injects only on `https://chatgpt.com/*`. It does not fetch ChatGPT
private APIs, contact an external backend, load remote code, or implement automatic summarisation. The signed-in live
interface has not been validated from this workspace.
