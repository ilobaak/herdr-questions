# Herdr Questions

Answer Codex CLI questions below or beside your terminal in Herdr for Windows. Select, edit, confirm or skip questions separately, then send one reply with an optional note.

![Questions for Herdr](preview.png)

## What you see

The terminal fills its normal space until questions arrive. On hosts that advertise `questionOverlay`, place checkboxes beside the original terminal choices and answer fields in unused space near the prompts. Keep the terminal visible and interactive. Reserve a single action row below it. The compact tray fits one row with roughly 560 logical pixels per question. The right panel and expanded list scroll vertically. Use the current theme and keep the terminal palette unchanged.

## How it behaves

Check local Codex sessions automatically. Show queued asynchronous questions during a turn and a numbered or bulleted list of at least two questions in the latest completed reply. Also recognize a question followed by sequential lettered choices within a longer reply. Offer lettered choices when available and a custom answer for every question. Dismiss hides the group. Collapsing lets the user reopen the draft. Keep checking running sessions after a tab switch and notify on background questions with a clear terminal match. Preserve drafts if a turn finishes. Keep Copy drafts available. Submit completed answers in one action even when the original turn has finished. If a newer turn invalidates an edited draft, allow editing and copying only. Exclude temporary and child threads. Retry failed reads after a delay. When several conversations in the same folder contain questions, identify each by title and short ID. Recheck the destination before submission and confirm ambiguous matches.

A choice toggles selection. Edit selection and Write a custom answer open multiline drafts. Confirm or Ctrl+Enter selects the text. Escape cancels a revision. Skip retains the draft for Undo skip. Submit answers and Enter in the optional note offer a review when blanks or drafts remain. No answer is sent on selection. Empty replies close without sending.

## Built from

The installer wraps one active tab in a column named `questions-host` and adds a zero-height `questions-panel` block with the `questions` mod. Its timer uses terminal metadata, focus and window visibility to schedule reads. Hosts with per-terminal support use the installed block as a template. Each mounted copy receives its terminal address and requests a dock size for that copy. Older hosts resize the single panel with layout.set or layout.resize. Native inputs, scroll and focus handles support the form. The SVG controls are included.

The installer checks the mod files, icons, Python, websockets, Herdr tools and Codex executable before creating the clone. The bridge calls hc and the app-server proxy. It also supports existing dedicated sessions created by earlier versions. It binds each question set to the terminal instance, thread, turn and ordered item IDs. A live reply uses turn/steer with the expected turn ID. A reply to a finished turn uses turn/start after a final check that the original turn is still the latest. See [README.md](README.md) for requirements, limitations and data flow.

## Watch out

Keep Herdr's original layout and use a clone. A terminal's current directory alone does not identify a thread. Use terminal rows only to locate questions already verified by the session helper. Read completed lists only from the final assistant message in the local Windows session. Recheck the questions and choices before sending. Preserve suspended drafts until the user dismisses them and never retry a send automatically.

## Done when

- A clean Windows install passes the installer check and `herdr-app check`. Selecting the clone leaves no empty bar under the terminal. The original layout remains unchanged.
- An ordinary Codex CLI session with five numbered questions opens a panel with five separate answers. Switching between the tray, list and side panel keeps the drafts.
- In a supported pane, scroll the live terminal and verify controls follow each current prompt. Keep the original text, formatting, command input and checked answers. A report with numbered question headings followed by benchmark results opens no form.
- A completed reply with an introduction, a single question, bulleted A/B choices and a recommendation opens one question with two choices. Submit answers sends the selection once without a second prompt for a verified destination.
- Confirm a custom answer, skip one question and leave another blank. The review counts the blanks and sends only the chosen responses after confirmation.
- Split two terminals in the same project with distinct conversation names. Check that each panel stays within its terminal when switching focus, changing placement and submitting. A verified match sends without a destination prompt.
- Start another conversation in the same terminal before sending. Verify the old form cannot send to the new conversation. If several matching destinations remain, confirm the title and short ID first.
- Switch away from a working tab. A question notification returns to that tab only when clicked.
- Switch back to the original layout and restore the clone. Existing keys and settings still work.
