# Herdr Questions

Answer Codex CLI questions below or beside your terminal in Herdr for Windows. Select, edit, confirm or skip questions separately, then send one reply with an optional note.

![Questions for Herdr](preview.png)

## What you see

A slim bar below the active terminal offers Link Codex and New Codex. For a linked session it shows the terminal and a short thread identifier. A question group opens a tray with a count, matching navigation controls at the top right and bottom left, layout icons, a submission button and a note field. The tray fits one row with roughly 560 logical pixels per question. The right panel and expanded list scroll vertically. Use the active theme for surfaces, text, muted labels, selected rows and accent outlines. Adjust the text and control colors against each surface, including translucent selection and input fills. Keep the terminal palette unchanged. Body text is 13 px with smaller controls.

## How it behaves

The bar waits while idle or working without a pending question. The form appears for queued asynchronous questions during a turn and for a numbered or bulleted list of at least two questions in the latest completed reply. Show explicit lettered choices when available. Otherwise offer Write an answer. Dismiss hides the same group until the user reconnects. Keep checking linked, running sessions after a tab switch while the window is visible. On the first background detection, post one notification with the count and terminal ID. Its pane.focus action returns to the original terminal only on click. Blocked actions and approvals stay in the CLI. Keep drafts editable after a turn finishes. Offer Copy drafts and Review & send. Require a separate Send new message confirmation before starting another turn. If the original question set changes or a newer turn replaces it, allow editing and copying only. Link offers existing local conversations in the same folder. Exclude temporary and child threads. Retry failed reads after a delay. If the destination is ambiguous or shared, show its title and short ID and require a separate click to send there. Keep drafts editable after size errors. New Codex launches a dedicated CLI and server in another local tab. The side, tray and list icons move the form with its answers. Arrows move one group, the number opens a picker, and Next unanswered wraps. Hover labels identify the icons.

A choice toggles selection. Edit selection and Write a custom answer open multiline drafts. Confirm or Ctrl+Enter selects the text. Escape cancels a revision. Skip retains the draft for Undo skip. Submit answers and Enter in the optional note offer a review when blanks or drafts remain. No answer is sent on selection. Empty replies close without sending.

## Built from

The installer wraps one active tab in a column named `questions-host` and adds a 36 px `questions-panel` block with the `questions` mod. No special props or other custom mods are required. The view uses Herdr focus, terminal records, layout, notifications, theme, window visibility, file writes and program execution. It uses terminal.open for a new CLI tab and layout.set or layout.resize to move the panel. The form uses native input, textarea, scroll and focus handles. The SVG controls are included.

Run the included installer to check the launcher, icons, Python, websockets, Herdr tools and Codex executable before creating the clone. The Python launcher runs the CLI with a dedicated local app-server socket. The bridge calls hc and the app-server proxy. It binds confirmed questions to the terminal instance, thread, turn and ordered item identifiers. A live reply uses turn/steer with the expected turn ID. A confirmed follow-up uses turn/start only after verifying the original questions still belong to the latest completed turn. Installation, required versions and the data flow are in [README.md](README.md).

## Watch out

Keep Herdr's original layout and use a clone. A terminal's current directory alone does not identify a thread. Never interpret terminal text as a pending question. Native mods occupy blocks outside the terminal, so the expanded list is below it and the optional note is separate from the terminal's prompt. Read completed lists only from the final assistant message in the local Windows session. Recheck the questions and choices before sending. Preserve suspended drafts until the user dismisses them and never retry a send automatically.

## Done when

- A clean Windows install passes the installer check and `herdr-app check`. Selecting the clone shows the Questions bar. The original layout remains unchanged.
- New Codex opens a local tab. Asking for five numbered questions opens a panel with five separate answers. Switching between the tray, list and side panel keeps the drafts.
- Confirm a custom answer, skip one question and leave another blank. The review counts the blanks and sends only the chosen responses after confirmation.
- Open a second conversation with `/new` before sending. No answer reaches the original conversation until the user confirms its destination. Back to answers retains the draft.
- Switch away from a working tab. A question notification returns to that tab only when clicked.
- Switch back to the original layout and restore the clone. Existing keys and settings still work.
