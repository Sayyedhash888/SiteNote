# SiteNote product guide

SiteNote gives developers and reviewers a shared record of what needs to change on a working preview and what happened after the fix. Each note keeps the feedback, its markup, the available before-and-after images, and the decision history together.

## Choose a notebook

| Mode | Who uses it | How review works |
| --- | --- | --- |
| **Zephyr** | A developer and a client or other reviewer | The developer sends a separate client invitation. The client leaves feedback, checks fixes, and approves or reopens them. |
| **Slate** | A developer working alone or with a coding agent | The developer keeps the notebook private, hands off tasks through MCP, and checks the results. |

Both modes support a public **Live URL**, a running **Localhost** app, and a local **File / folder**. Managed notebooks use **Developer Key / Sync** to bring the notebook list to another device. In a local Express installation, the **Project name** dropdown remembers developer reviews opened in that browser. [Preview setup](SETUP.md)

## Mark up a preview

1. Use **Browse** to navigate, scroll, or change the preview state.
2. Use **Marker** or **Mark** to draw, or **Text** to place a label on the page. The desktop toolbar also offers **Shapes**, **Arrow**, and more drawing tools. Developers can choose **Add note** to type feedback in the notebook.
3. Select **Share note** or use **Browse** to commit the draft. Press **I** while focus is outside an editor to use the Browse shortcut. When a Live URL cannot report its scroll position, sharing keeps the captured view visible. Select **Browse** from that captured view to resume live navigation. A clean draft creates no note.
4. SiteNote first tries DOM capture through the local relay or staging widget. When prompted for tab capture, choose the SiteNote tab. You can reuse that permission while the review is open. If both paths fail, SiteNote saves the markup and says no page snapshot was saved. **Retry capture** is available if the original view is held and this browser has a capture method. You can also choose **Draft options → Add screenshot** before sharing. Open the note or choose **Locate pin** to see its saved evidence.

Desktop developers can switch between **Fit** and **Mobile (390 px)**, reload the preview, or open the site in another tab. The fullscreen button moves the editing tools over the preview. Press **F** three times while focus is in the notebook to toggle it, or use **Esc** to exit. With a text label focused, arrow keys move it, **Enter** edits it, and **Delete** removes it.

Drag a placed label in **Text** mode, or use its move handle while typing. Saved drawings use percentages of the captured viewport. On supported relayed pages, markup can return when the original target becomes visible. For Live URLs whose scroll position is unavailable, use **Notes** to view saved snapshots, markup, or drawings. **Clear canvas** clears the current drawing draft. **Undo clear** is available for ten seconds or until you start new markup. **Show on site** brings a saved mark back into view when the target can be matched.

## Review a fix

1. The developer reloads the updated preview and chooses **Mark fixed**. Capture the updated view or attach a cropped after image, then select **Send for approval**.
2. Select **Invite client → Copy Review fixes link** to send the queue of fixes with saved after images. The ordinary **Client link** opens the preview for new feedback. Clients can also open **Review fixes** from **Notes**.
3. Compare **Before** and **After**. **Looks good** approves the fix. **Needs more work** records follow-up feedback and reopens the note. The queue advances after the decision is saved and summarizes the results at the end. Reloading the same tab resumes the queue.

**Activity** keeps earlier fixes, actors, and feedback. Approval records the reviewer’s self-reported name. Start a new note for further work on an approved item. **Download WebP** saves a copy of an available image at its original proportions.

## Find and export feedback

- Filter by **Open**, **Fixed**, or **Approved**. Search notes, labels, replies, names, and history.
- Managed notebooks can show **Session History** by page or review session. Older notes with missing images retain their text and markup.
- Use **Settings → Export & Data → Download feedback packet** for a ZIP with `packet.json` and `NOTES.md`. The packet includes notes, markers, and snapshot metadata. Use **Download WebP** in a comparison to export an image.
- Automatic packet downloads wait ten seconds after the last client tab disconnects. A returning client cancels the download during that period. A ready banner offers a manual download if the browser blocks it.

## Access and privacy

- **Invite client** creates a client link. Keep the developer link and bridge command private. Anyone holding a valid client invitation can act as a client in that notebook.
- Managed notebook invitations last seven days. **Extend +7 days** preserves an invitation, and **Regenerate link** ends access through the previous one. **End client access** revokes client access while preserving the developer’s notes and evidence. Standalone reviews offer optional expiry.
- Reviews store bounded WebP stills. Authorized browsers cache images in IndexedDB. Local Bridge and staging-widget pins may also include DOM context such as element text, selector, and viewport. That context is shared with reviewers and the developer’s MCP integration.

## Review on your staging site

Create a Zephyr notebook for the HTTPS staging URL. Under **Invite client → Review on your staging site**, copy the script tag to that site and share the separate widget invitation privately. The widget uses the guest credential in the invitation’s URL fragment and can attach page and element context to submitted notes. Use the notebook link to compare and approve fixes.

The staging site’s content security policy must allow the script, API requests, and widget styles. Only the configured staging origin can submit widget notes. [Browser and capture troubleshooting](SETUP.md#troubleshooting)

The generated widget tag includes `data-preview-capture`. This opts the page into automatic snapshots when it is framed by the SiteNote origin that serves the widget. Update an existing widget tag to enable iframe capture. The iframe continues to load directly from the staging site.
